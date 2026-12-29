"""Validates the lesson text and writes data.json, strokes.json and the two audio packs.

usage: python3 build.py <word list json> <hanzi-writer-data dir> <kokoro model dir>
"""
import json, os, re, subprocess, sys, unicodedata, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

import sherpa_onnx
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.dirname(HERE)
AUDIO = os.path.join(HERE, "clips")
RAW = "https://raw.githubusercontent.com/hugolpz/audio-cmn/master/64k"
TONE_MARKS = {"\u0304": 1, "\u0301": 2, "\u030c": 3, "\u0300": 4}
TONE_DRILL = ["ma", "ba", "shi", "tang", "wu", "yi", "mai", "guo", "fang", "qing"]
FEMALE, MALE = 3, 58
# Isolated words often come out with a stray leading sound. These voice, punctuation
# and speed choices are the ones a speech recogniser transcribed exactly.
WORD_DEFAULT = (10, "", 0.85)
WORD_VOICES = {"早上": (10, "。", 0.85), "下雨": (10, "。", 0.85), "出租车": (20, "", 0.85),
               "哪儿": (44, "。", 0.95), "这儿": (44, "", 0.95), "星期天": (30, "", 0.95)}


def rows(name):
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return [line.rstrip("\n").split("|") for line in f if line.strip()]


def to_numeric(syllable):
    tone, letters = 5, ""
    for ch in unicodedata.normalize("NFD", syllable.lower()):
        if ch in TONE_MARKS:
            tone = TONE_MARKS[ch]
        else:
            letters += ch
    return unicodedata.normalize("NFC", letters), tone


def fetch(path):
    try:
        with urllib.request.urlopen(f"{RAW}/{urllib.parse.quote(path)}") as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def normalise(src, dst):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", src, "-af",
                    "silenceremove=start_periods=1:start_threshold=-50dB,loudnorm=I=-18:TP=-2,apad=pad_dur=0.15",
                    "-ac", "1", "-ar", "24000", "-b:a", "48k", dst], check=True)


def pack():
    """Joins the clips into two files and returns {clip: [pack, start, end]}."""
    index = {}
    for name, prefixes in (("words", "wt"), ("sentences", "sqa")):
        at = 0
        with open(os.path.join(OUT, name + ".mp3"), "wb") as out:
            for file in sorted(f for f in os.listdir(AUDIO) if f[0] in prefixes and f.endswith(".mp3")):
                with open(os.path.join(AUDIO, file), "rb") as f:
                    size = out.write(f.read())
                index[file[:-4]] = [name, at, at + size]
                at += size
    return index


def main(list_path, stroke_dir, model_dir):
    words = rows("words.txt")
    known = [w[0] for w in words]
    source = json.load(open(list_path, encoding="utf-8"))
    official = {w["simplified"] for w in source}
    assert len(known) == len(set(known)), "duplicate word"
    assert set(known) == official, (set(known) ^ official)
    glosses = [w[2] for w in words]
    assert len(glosses) == len(set(glosses)), "two words share a meaning"

    plain = lambda s: re.sub(r"[^a-zü]", "", to_numeric(s)[0])
    readings = {w["simplified"]: {plain(f["transcriptions"]["pinyin"]) for f in w["forms"]} for w in source}
    for hanzi, pinyin, _ in words:
        assert plain(pinyin) in readings[hanzi], (hanzi, pinyin, readings[hanzi])

    sentences = [{"t": s.split(), "en": en} for s, en in rows("sentences.txt")]
    dialogues = [{"k": k, "q": q.split(), "a": a.split(), "qen": qe, "aen": ae} for k, q, a, qe, ae in rows("dialogues.txt")]
    blanks = []
    for s, wrong, en in rows("blanks.txt"):
        tokens = s.split()
        i = next(i for i, t in enumerate(tokens) if t[0] == "[")
        tokens[i] = tokens[i][1:-1]
        blanks.append({"t": tokens, "i": i, "wrong": wrong.split(), "en": en})
    for tokens in [x["t"] for x in sentences] + [x["q"] for x in dialogues] + [x["a"] for x in dialogues] \
            + [x["t"] for x in blanks] + [x["wrong"] for x in blanks]:
        unknown = [t for t in tokens if t not in official and t not in "，？！"]
        assert not unknown, (tokens, unknown)

    chars = sorted({c for w in known for c in w})
    strokes = {c: json.load(open(os.path.join(stroke_dir, c + ".json"), encoding="utf-8")) for c in chars}
    json.dump(strokes, open(os.path.join(OUT, "strokes.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    os.makedirs(AUDIO, exist_ok=True)
    m = lambda n: os.path.join(model_dir, n)
    tts = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                model=m("model.onnx"), voices=m("voices.bin"), tokens=m("tokens.txt"), data_dir=m("espeak-ng-data"),
                dict_dir=m("dict"), lexicon=m("lexicon-us-en.txt") + "," + m("lexicon-zh.txt")),
            num_threads=os.cpu_count())))
    tmp = os.path.join(AUDIO, "tmp.wav")

    def synth(tokens, name, voice, speed=0.85):
        audio = tts.generate("".join(tokens), sid=voice, speed=speed)
        sf.write(tmp, audio.samples, audio.sample_rate)
        normalise(tmp, os.path.join(AUDIO, name + ".mp3"))

    def save_recording(data, name):
        raw = os.path.join(AUDIO, name + ".raw")
        with open(raw, "wb") as f:
            f.write(data)
        normalise(raw, os.path.join(AUDIO, name + ".mp3"))
        os.remove(raw)

    def word_path(hanzi, pinyin):
        syllable, tone = to_numeric(pinyin)
        if len(hanzi) == 1 and tone < 5:
            return f"syllabs/cmn-{syllable.replace('ü', 'v')}{tone}.mp3"
        return f"hsk/cmn-{hanzi}.mp3"

    def record(job):
        name, path = job
        data = fetch(path)
        if data:
            save_recording(data, name)
        return bool(data)

    tone_jobs = [(f"t-{s}{t}", f"syllabs/cmn-{s}{t}.mp3") for s in TONE_DRILL for t in range(1, 5)]
    with ThreadPoolExecutor(8) as pool:
        recorded = list(pool.map(record, [(f"w{i}", word_path(w[0], w[1])) for i, w in enumerate(words)]))
        assert all(pool.map(record, tone_jobs)), "missing tone recording"
    entries = [[*w, int(ok)] for w, ok in zip(words, recorded)]
    for i, (hanzi, _, _, is_recorded) in enumerate(entries):
        if not is_recorded:
            voice, mark, speed = WORD_VOICES.get(hanzi, WORD_DEFAULT)
            synth([hanzi, mark], f"w{i}", voice, speed)
    for i, s in enumerate(sentences):
        synth(s["t"], f"s{i}", MALE if i % 2 else FEMALE)
    for i, d in enumerate(dialogues):
        synth(d["q"], f"q{i}", MALE if i % 2 else FEMALE)
        synth(d["a"], f"a{i}", FEMALE if i % 2 else MALE)
    os.remove(tmp)

    json.dump({"words": entries, "tones": TONE_DRILL, "sentences": sentences, "dialogues": dialogues, "blanks": blanks, "clips": pack()},
              open(os.path.join(OUT, "data.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(len(entries), "words;", sum(1 - e[3] for e in entries), "synthesised:", [e[0] for e in entries if not e[3]])
    print(len(sentences), "sentences;", len(dialogues), "dialogues;", len(blanks), "blanks;", len(chars), "characters")


if __name__ == "__main__":
    main(*sys.argv[1:])
