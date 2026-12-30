#!/usr/bin/env python3
"""Sermon backlog driver: transcribe feed items newest-first, one commit+push each."""
import json, os, re, subprocess, sys, time

REPO = "/Users/paulshippy/Dev/center-church"
TODO = json.load(open("/Users/paulshippy/.cache/sermon-transcribe/sermon-todo.json"))
LOG = "/Users/paulshippy/.cache/sermon-transcribe/sermon-progress.log"
# Working-file prefix (overridable so concurrent lanes don't share files).
OUT = os.environ.get("OUT_PREFIX", "/tmp/sermon-tmp")
# Transcriber: the Vein app (driven by transcribe-vein.sh) by default
# since 2026-12-27 — ~10x faster than whisper.cpp on this Mac with
# equally good text and no unpunctuated-collapse failures. Set
# TRANSCRIBE_SCRIPT=./scripts/transcripts/transcribe-local.sh to fall
# back to whisper.cpp.
TRANSCRIBE_SCRIPT = os.environ.get("TRANSCRIBE_SCRIPT", "./scripts/transcripts/transcribe-vein.sh")

def log(msg):
    print(msg, flush=True)
    with open(LOG, "a") as f:
        f.write(msg + "\n")

def kebab(s):
    s = s.lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return re.sub(r"-+", "-", s)

def slug_for(title):
    m = re.match(r"\s*guest\s+speaker\s*:\s*(.+)", title, re.I)
    if m:
        rest = m.group(1).strip()
        pm = re.match(r"(.+?)\s*\((.+)\)\s*$", rest)
        if pm:
            name, passage = pm.group(1).strip(), pm.group(2).strip()
            return "transcript-guest-" + kebab(name + " " + passage)
        return "transcript-guest-" + kebab(rest)
    m2 = re.match(r"^(.+?\d[^:]*:\s*[\d\-\s,]+)\s+-\s+.+$", title.strip())
    base = m2.group(1) if m2 else title.strip()
    base = re.sub(r"^(the|a|an)\s+", "", base, flags=re.I)
    return "transcript-" + kebab(base)

def speaker_series(title, desc=""):
    m = re.match(r"\s*guest\s+speaker\s*:\s*(.+)", title, re.I)
    if m:
        rest = m.group(1).strip()
        pm = re.match(r"(.+?)\s*\(.+\)\s*$", rest)
        name = pm.group(1).strip() if pm else rest
        return name, ""
    # Feed convention (PUBLISHING.md): episodes end their description with
    # "Speaker: Full Name" — the same line src/feed.js parses for the
    # archive. Without this, non-Acts/non-guest episodes (e.g. Frank
    # Lundy's "Selections From Genesis 6-10") fell through to
    # add-transcript.sh's Rich Richardson default. Fall back to a
    # "Pastor Full Name" attribution in the description prose.
    speaker = None
    sm = re.search(r"\bSpeaker\s*:\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)", desc or "")
    if not sm:
        sm = re.search(r"\bPastor\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)", desc or "")
    if sm:
        speaker = sm.group(1).strip()
    if re.match(r"\s*acts\b", title, re.I):
        return speaker, None  # series defaults to Acts; speaker None -> Rich
    return speaker, ""  # speaker None -> Rich default, no series

def run(cmd, env=None):
    e = dict(os.environ)
    if env:
        e.update(env)
    return subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, env=e)

def dur_secs(d):
    try:
        s = 0
        for x in str(d).split(":"):
            s = s * 60 + int(x)
        return s
    except (ValueError, TypeError):
        return 0

# Silence floor for speech audio (dB). Digital silence reads -91 dB (ffmpeg's
# floor); real speech averages far above this even when quietly recorded.
SILENT_MEAN_DB = -60.0
# Hallucination tripwire: unique-token share below this means the decoder got
# stuck (e.g. "Thank you." x91 on silence). Real speech never gets near it.
MIN_UNIQUE_RATIO = 0.05

def is_silent_audio(volumedetect_output):
    """Parse ffmpeg volumedetect output; True if the file is (near-)silence.

    Fail-open: if the level can't be determined, return False so a
    transcription quirk never blocks a real sermon. The repetition gate below
    is the backstop.
    """
    m = re.search(r"mean_volume:\s*(\S+)\s*dB", volumedetect_output or "")
    if not m:
        return False
    v = m.group(1)
    if v in ("-inf", "n/a", "-Inf"):
        return True
    try:
        return float(v) < SILENT_MEAN_DB
    except ValueError:
        return False

def punct_reason(text, nwords):
    """Return a skip reason if the transcript has (almost) no sentence
    punctuation. Whisper without an initial prompt can lock into an
    all-lowercase, unpunctuated style for a whole file (2026-12-20,
    Matthew 1:18–25: 0 enders in 5,402 words); the renderer needs
    sentence boundaries or the sermon becomes one giant paragraph.
    Real speech ends a sentence every ~15–25 words, so 1 per 60 words
    is a generous floor. transcribe-local.sh passes a "fully
    punctuated" prompt and the default Vein app does not have this
    failure mode — this gate is the backstop either way."""
    punct = sum(text.count(c) for c in ".!?")
    if punct < max(10, nwords // 60):
        return f"unpunctuated ({punct} sentence-enders in {nwords} words)"
    return None

def repetition_reason(word_list):
    """Return a skip reason if the transcript looks like decoder hallucination."""
    toks = [re.sub(r"[^\w']", "", w.lower()) for w in word_list]
    toks = [t for t in toks if t]
    if not toks:
        return "empty transcript"
    uniq = len(set(toks))
    if uniq / len(toks) < MIN_UNIQUE_RATIO:
        return f"repetitive/hallucinated ({len(toks)} words, {uniq} unique)"
    return None

def _run(start, maxn):
    done, skipped = [], []
    finished = True
    dl_fails = 0  # consecutive download failures: >=3 means the network
    # itself is down (e.g. curl rc=6), so stop for a later retry instead of
    # "completing" by skipping the whole rest of the backlog.
    for n, item in enumerate(TODO[start:start + maxn], start=start):
        man = json.load(open(os.path.join(REPO, "public/transcripts.json")))
        if item["guid"] in man:
            log(f"[{n}] SKIP already in manifest: {item['title']}")
            skipped.append((item["title"], "already transcribed"))
            continue
        slug = slug_for(item["title"])
        if os.path.exists(os.path.join(REPO, "public/sermons", slug + ".html")):
            slug = slug + "-" + item["pubdate"].replace("-", "")
        speaker, series = speaker_series(item["title"], item.get("desc", ""))
        log(f"[{n}] START {item['title']} slug={slug} speaker={speaker!r} series={series!r}")
        for f in [OUT + ".mp3", "/tmp/sermon-src.bin", OUT + ".wav"]:
            run(["rm", "-f", f])
        # Hour-long uploads OOM large-v3-turbo on this machine: use medium.
        # (Whisper only — the Vein app has no such fallback, and needs
        # none: measured fine on hour-long files.)
        tenv = {}
        if TRANSCRIBE_SCRIPT.endswith("transcribe-local.sh"):
            tenv = {"THREADS": os.environ.get("THREADS", "8"),
                    "PROMPT": f"This is a Sunday sermon on {item['title']}. Sentences are fully punctuated."}
            if dur_secs(item.get("duration")) > 50 * 60:
                tenv["MODEL_NAME"] = "ggml-medium.bin"
                log(f"[{n}] long episode ({item.get('duration')}), using medium model")
        elif TRANSCRIBE_SCRIPT.endswith("transcribe-vein.sh"):
            # Name the recording in the Vein library after the episode,
            # not after the generic OUT basename (sermon-new/-tmp).
            tenv = {"VEIN_TITLE": item["title"]}
        # Normalize everything to 16kHz mono wav before transcribing:
        # whisper-cli segfaults on m4a/mp4 uploads (Vein reads them
        # directly, but the uniform wav also feeds the silence check
        # below and keeps the whisper fallback drop-in).
        dl = run(["curl", "-sSL", "--max-time", "300", "-o", "/tmp/sermon-src.bin", item["audio"]])
        cv = run(["ffmpeg", "-y", "-v", "error", "-i", "/tmp/sermon-src.bin",
                  "-ac", "1", "-ar", "16000", OUT + ".wav"])
        if dl.returncode != 0 or cv.returncode != 0 or not os.path.exists(OUT + ".wav"):
            log(f"[{n}] DOWNLOAD/CONVERT FAILED dl={dl.returncode} cv={cv.returncode}")
            skipped.append((item["title"], "download/convert failed"))
            dl_fails += 1
            if dl_fails >= 3:
                log("3 consecutive download failures — network looks down, stopping for retry later.")
                sys.exit(1)
            continue
        dl_fails = 0
        # 2026-11-29: the feed published a sermon whose MP3 was 45 min of
        # digital silence; whisper hallucinated "Thank you." x91 and the
        # word-count gate passed it. Scan levels first (fast: <1s) and skip
        # silent audio before paying for a transcribe.
        sv = run(["ffmpeg", "-i", OUT + ".wav", "-af", "volumedetect",
                  "-f", "null", "-"])
        if is_silent_audio((sv.stderr or "") + (sv.stdout or "")):
            log(f"[{n}] SILENT AUDIO, skipping (will retry on a later run)")
            skipped.append((item["title"], "silent audio"))
            continue
        t = run([TRANSCRIBE_SCRIPT, OUT + ".wav", OUT], tenv)
        if t.returncode != 0:
            log(f"[{n}] transcribe rc={t.returncode}, 120s cooldown + one retry")
            time.sleep(120)
            t = run([TRANSCRIBE_SCRIPT, OUT + ".wav", OUT], tenv)
        if t.returncode != 0:
            log(f"[{n}] TRANSCRIBE FAILED: {(t.stdout + t.stderr)[-2000:]}")
            skipped.append((item["title"], "transcribe failed"))
            continue
        try:
            text = open(OUT + ".txt").read()
        except OSError:
            text = ""
        words = text.split()
        if len(words) < 100:
            log(f"[{n}] EMPTY/BROKEN transcript ({len(words)} words), skipping")
            skipped.append((item["title"], f"only {len(words)} words"))
            continue
        rep = repetition_reason(words)
        if rep:
            log(f"[{n}] {rep.upper()}, skipping")
            skipped.append((item["title"], rep))
            continue
        punct = punct_reason(text, len(words))
        if punct:
            log(f"[{n}] {punct.upper()}, skipping (will retry on a later run)")
            skipped.append((item["title"], punct))
            continue
        cmd = ["./scripts/transcripts/add-transcript.sh",
               "--transcript-file", OUT + ".txt",
               "--transcript-words", OUT + ".words.json",
               "--pause-gap", "1.4",
               "--title", item["title"], "--slug", slug,
               "--pubdate", item["pubdate"], "--guid", item["guid"],
               "--audio-url", item["audio"], "--duration", item["duration"],
               "--description", item["desc"] or item["title"]]
        if speaker is not None:
            cmd += ["--speaker", speaker]
        if series is not None:
            cmd += ["--series", series]
        a = run(cmd)
        if a.returncode != 0:
            out = (a.stdout + a.stderr)
            if "push" in out.lower() and "fail" in out.lower():
                log(f"[{n}] push failed, trying pull --rebase + retries")
                ok = False
                last_err = ""
                for attempt in range(5):
                    run(["git", "pull", "--rebase"])
                    p = run(["git", "push"])
                    if p.returncode == 0:
                        ok = True
                        break
                    last_err = (p.stdout + p.stderr)[-500:]
                    run(["git", "fetch", "origin", "-q"])
                    if item["title"] in run(["git", "log", "origin/main", "--oneline", "-8"]).stdout:
                        log(f"[{n}] commit already on origin (pushed by peer lane)")
                        ok = True
                        break
                if not ok:
                    log(f"PUSH STILL FAILING — stopping. last error: {last_err}")
                    finished = False
                    break
            else:
                log(f"[{n}] ADD FAILED: {(a.stdout + a.stderr)[-1500:]}")
                skipped.append((item["title"], "add-transcript failed"))
                continue
        htmlp = os.path.join(REPO, "public/sermons", slug + ".html")
        st = run(["git", "status", "--short"])
        lg = run(["git", "log", "--oneline", "-5"])
        # Ignore noise from the concurrent podcast lane and Finder files:
        # only our own staged/unstaged changes count as dirty.
        dirty = [l for l in st.stdout.splitlines()
                 if ".DS_Store" not in l and "public/podcast/" not in l
                 and l.strip()]
        if os.path.exists(htmlp) and item["title"] in lg.stdout and not dirty:
            log(f"[{n}] DONE {slug} ({len(words)} words) {lg.stdout.strip()}")
            done.append(slug)
        else:
            log(f"[{n}] VERIFY ISSUE html={os.path.exists(htmlp)} inlog={item['title'] in lg.stdout} dirty={len(dirty)}")
            if os.path.exists(htmlp) and item["title"] in lg.stdout:
                done.append(slug)
            else:
                skipped.append((item["title"], "verify failed"))
    log(f"SUMMARY done={len(done)} skipped={len(skipped)}")
    log("DONE: " + ", ".join(done))
    log("SKIPPED: " + json.dumps(skipped))
    if finished:
        log("ALL DONE")
    else:
        sys.exit(1)

if __name__ == "__main__":
    start = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    maxn = int(sys.argv[2]) if len(sys.argv) > 2 else len(TODO)
    _run(start, maxn)
