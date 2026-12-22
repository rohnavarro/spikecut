# spikecut

**Finds the moments worth clipping in a stream and cuts them into vertical clips.** Works on a recorded video or on a live channel.

[Português](README.pt-BR.md)

![On the left, a fake game stream and a chart of its chat; on the right, the vertical clip spikecut made from the spike](docs/demo.gif)

*Everything in this picture is synthetic, and the clip on the right is real output with the default detector. Rebuild it with `python3 docs/demo/make.py`.*

A six-hour stream has maybe five minutes people would share. spikecut listens for them: chat bursting into laughter, the audio jumping, the streamer saying "oh my god". When several of those agree, it cuts the moment with its setup included, frames it in 9:16, adds word-by-word captions and a title, and drops it in a folder.

It runs on a plain CPU. No account, API key or database.

## Quick start

You need Docker, or Node 24+ and ffmpeg (with libass, which most builds include).

```sh
git clone https://github.com/rohnavarro/spikecut && cd spikecut

# no video at hand? make a synthetic one: 3 min, with a loud burst at 2:30
scripts/synthetic.sh video.mp4 180 150

node bin/spikecut.ts run video.mp4 --title "wait for it"
```

```
m153  130.0-170.0 s  score 1  [loud z=20.1]  file: data/outbox/2026-…_video_m153
```

The folder it prints has `video.mp4` (1080x1920) and `post.json` (title, times, score, why it was picked).

With Docker, the same thing:

```sh
docker compose run --rm spikecut run video.mp4 --title "wait for it"
```

`spikecut find video.mp4` only lists the moments, as JSON, without rendering.

## Better results: chat and speech

Loudness alone finds shouting. Chat and speech find the rest.

**Chat log.** One JSON per line, `t` in milliseconds from the start of the video:

```json
{"t": 151200, "user": "someone", "text": "HAHAHAHA"}
```

**Transcript.** Gives you captions, and spoken reactions become a signal too. The Docker image already has what it needs; elsewhere, `pip install "faster-whisper<2" "av<17"`.

```sh
python3 scripts/transcribe.py video.mp4 > words.json
node bin/spikecut.ts run video.mp4 --chat chat.jsonl --words words.json
```

For captions without transcribing hours of video, leave out `--words` and set `transcribe.command` in the config. Only the chosen moments are transcribed.

## Live channels

```sh
cp config.example.json config.json   # put your channels in it
docker compose up -d
```

| Field | What it is |
|---|---|
| `name` | Folder name for this channel's clips |
| `source` | Any URL [streamlink](https://streamlink.github.io) can open (Twitch, YouTube and many more), or a local file to rehearse with |
| `twitchChat` | Twitch channel whose chat to read. Anonymous and read-only. Optional |
| `quality` | streamlink quality. Default `best` |

spikecut waits for the channel to go live, keeps the last 20 minutes on disk and cuts each moment about 40 seconds after it ends. The buffer takes roughly 1 GB per channel at 1080p.

Outside Docker, `pip install streamlink` and run `node bin/spikecut.ts watch`.

## Framing

`fit` (default) shows the whole frame over a blurred copy of itself. `stack` puts the facecam on top and the game below, like the picture above. Tell it where the face is, in fractions of the frame:

```json
"render": {
  "layout": "stack",
  "webcam":   { "x": 0.74, "y": 0.04, "w": 0.23, "h": 0.32 },
  "gameplay": { "x": 0.05, "y": 0,    "w": 0.60, "h": 1 }
}
```

`render.font` takes the name of any installed font.

## How it decides

Everything is counted in 5-second windows and compared with **that same stream's last hour**, using a median-based z-score. A chat with ten people and one with ten thousand follow the same rules.

| Signal | Fires when | Can start a clip alone? |
|---|---|---|
| Laughter | A wave of "haha", "lol", "kkkk", "jajaja" or laugh emotes lasting 10 s or more | Yes |
| Loudness | The audio jumps about 8 dB above its usual level | Yes |
| Speech | Reaction phrases pile up (`lexicon`) | Yes |
| Hype | "wow", "gg", "clutch" in chat | Only with `"hype": 1` |
| Chat volume | Many more messages than usual | No, it only adds to another signal |

The strongest signal sets the score, and each one that agrees adds to it. The clip starts 20 seconds before the reaction, because a punchline without its setup is just noise. Nearby moments are merged.

**No clips?** The first two minutes are only used to learn what is normal. For short videos, lower `detector.warmupWindows` (24 windows = 2 minutes). If the picks are weak, raise `clips.minScore`. Every threshold, with the reason behind it, is in [`src/fusion.ts`](src/fusion.ts), and anything there can be set under `detector`.

## Add a judge

Signals say *something happened*, not *it is good*. `judge.command` is any command that gets the clip and its `moment.json`, and prints a score from 0 to 1 and, if you like, a title:

```json
"judge": { "command": "python3 my_judge.py", "minScore": 0.5 }
```

```json
{"score": 0.82, "title": "he did not see it coming"}
```

Clips below `minScore` never reach the outbox. A vision model works well here, and so does a script that asks you.

## Publishing

Finished clips go to `data/outbox`, one folder each. spikecut does not post to social networks. To send clips somewhere, implement `Publisher` in [`src/publish.ts`](src/publish.ts) (one method) and add it to `PUBLISHERS`, using the platform's official API.

Only clip streams you own or have permission to use, and follow the platform's rules.

## Good to know

- Files in `data/clips` and `data/outbox` are never deleted for you.
- Built-in live chat is Twitch only. For other sites, live detection uses loudness.
- In live mode, speech is used for captions but not for detection.
- The commands in `judge` and `transcribe` run in your shell. Treat `config.json` as code.
- Laughter and reaction words come in English, Portuguese and Spanish flavours. Add yours in `chatWords` and `lexicon`.

## Design notes

These come from running a private, much bigger version of this on real live streams:

- **Relative beats absolute.** A fixed "50 messages" threshold is wrong for every channel but one.
- **Chat volume is a poor judge.** Giveaways, raids and polls spike it too. Moments opened by laughter were kept far more often, so volume only reinforces.
- **One bar is noise.** A real joke keeps chat laughing for three windows or more.
- **Cut wide.** Most bad clips were good moments that started too late.
- **Copy, don't re-encode, the live buffer.** Capture costs almost no CPU, and the encoder only runs for what was picked.
- **Captions follow the voice.** Text disappears 150 ms after the word ends. Captions left hanging over silence look broken.

## Development

```sh
npm test   # needs ffmpeg; about a minute, part of it plays a "live" in real time
```

There is no build step and there are no npm dependencies: Node runs the TypeScript directly.

## License

[MIT](LICENSE). ffmpeg, streamlink and faster-whisper are separate programs with their own licenses.
