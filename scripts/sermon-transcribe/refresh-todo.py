#!/usr/bin/env python3
"""Rebuild the sermon backlog todo from the live RSS feed (newest first).

Same schema as the original todo: idx/title/pubdate/guid/audio/duration/desc.
Run before the driver so newly published sermons are picked up.
"""
import html as H
import json
import re
import sys
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

FEED = "https://hub.centergilbert.com/media/podcast/30626/feed.rss"
OUT = "/Users/paulshippy/.cache/sermon-transcribe/sermon-todo.json"
IT = "{http://www.itunes.com/dtds/podcast-1.0.dtd}"


def clean(s):
    s = re.sub(r"<[^>]+>", " ", H.unescape(s or ""))
    return re.sub(r"\s+", " ", s).strip()


def main():
    # The feed sits behind Fastly with s-maxage≈1 week: a plain fetch can
    # return a pre-publish snapshot at this POP for days (Matthew 1:18–25
    # hid for 7h on 2026-12-20; Philippians 1:8–11 missed every watcher
    # tick on 2026-12-27). Fastly's cache key ignores the query string
    # but the response Varies on Authorization, so a dummy bearer token
    # with a fresh nonce per fetch forces a miss to origin, which
    # ignores it on the public RSS. Same trick as src/feed.js getFeed.
    # The token is not a credential.
    headers = {
        "User-Agent": "curl/8.0",
        "Authorization": "Bearer centerchurch-feed-cache-" + uuid.uuid4().hex,
    }
    req = urllib.request.Request(FEED, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as r:
        root = ET.parse(r).getroot()
    items = []
    for it in root.find("channel").findall("item"):
        enc = it.find("enclosure")
        try:
            pub = parsedate_to_datetime(it.findtext("pubDate")).date().isoformat()
        except (TypeError, ValueError):
            pub = ""
        items.append({
            "title": (it.findtext("title") or "").strip(),
            "pubdate": pub,
            "guid": (it.findtext("guid") or "").strip(),
            "audio": enc.get("url") if enc is not None else "",
            "duration": (it.findtext(IT + "duration") or "").strip(),
            "desc": clean(it.findtext("description") or it.findtext(IT + "summary")),
        })
    items = [x for x in items if x["guid"] and x["audio"]]
    for n, x in enumerate(items):
        x["idx"] = n
    with open(OUT, "w") as f:
        json.dump(items, f)
    print(f"wrote {len(items)} items to {OUT}")


main()
