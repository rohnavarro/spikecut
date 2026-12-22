<p align="center"><img src="docs/banner.svg" alt="spikecut" width="100%"></p>

<p align="center"><b>Your stream has five good minutes in it. spikecut finds them and cuts them into vertical clips.</b></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-ff6b4a?style=flat-square&labelColor=12121c" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-24%2B-5fd4b1?style=flat-square&labelColor=12121c" alt="Node 24+">
  <img src="https://img.shields.io/badge/npm%20dependencies-0-ffe600?style=flat-square&labelColor=12121c" alt="0 npm dependencies">
</p>

<p align="center"><a href="#quick-start">Quick start</a> · <a href="#live-channels">Live channels</a> · <a href="#how-it-decides">How it decides</a> · <a href="#what-we-tested">What we tested</a> · <a href="README.pt-BR.md">Português</a></p>

![On the left, a fake game stream and a chart of its chat; on the right, the vertical clip spikecut made from the spike](docs/demo.gif)

<p align="center"><sub>Everything here is synthetic, and the clip on the right is real output with the default detector. Rebuild it with <code>python3 docs/demo/make.py</code>.</sub></p>

It works on a recorded video or on a live channel. spikecut listens for chat bursting into laughter, the audio jumping, the streamer saying "oh my god". When something spikes, you get a clip with:

- **the setup included**, starting 20 seconds before the reaction
- **cuts at sentence edges**, when there is a transcript
- **9:16 framing**, whole frame or facecam on top of the game
- **word-by-word captions** and a title

It runs on a plain CPU. No account, API key or database.

> [!NOTE]
> It works best where chat is busy and laughs a lot. In a quiet chat, expect few clips or none. The numbers, good and bad, are in [What we tested](#what-we-tested).

## How it works

```mermaid
flowchart LR
  V["Video or live channel"] --> L["Loudness"]
  V --> C["Chat"]
  V --> S["Speech"]
  L & C & S --> D{"Spike?"}
  D -->|yes| K["Cut at sentence edges"] --> R["9:16, captions, title"] --> J["Your judge, optional"] --> O["data/outbox"]
  O ~~~ Z["&emsp;&emsp;&emsp;&emsp;&emsp;&emsp;"]
  style Z fill:none,stroke:none
```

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

The default model, `turbo`, downloads 1.6 GB once and uses 2 to 3.5 GB of RAM while it runs. `WHISPER_MODEL=small` needs about 1 GB, but over game audio it made up whole phrases in our Portuguese tests. Set `WHISPER_LANGUAGE` if you know the language.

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

spikecut waits for the channel to go live, keeps the last 20 minutes on disk and cuts each moment about 40 seconds after it ends. The buffer takes about 500 MB per channel at 720p and 1 GB at 1080p.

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

Everything is counted in 5-second windows and compared with **that same stream's last hour**, using a median-based z-score. A chat with hundreds of people and one with thousands follow the same rules. Very small chats rarely fire: a laugh spike needs at least 5 laughing messages in one window.

| Signal | Fires when | Can start a clip alone? |
|---|---|---|
| Laughter | A burst of "haha", "lol", "kkk", "jajaja" or laugh emotes across two windows or more | Yes |
| Loudness | The audio jumps about 8 dB above its usual level | Yes |
| Speech | Reaction phrases pile up (`lexicon`) | Yes |
| Hype | "wow", "gg", "clutch" in chat | Only with `"hype": 1` |
| Chat volume | Many more messages than usual | No, it only adds to another signal |

The strongest signal sets the score, and each one that agrees adds to it. The clip starts 20 seconds before the reaction, because a punchline without its setup is just noise. Nearby moments are merged. With a transcript, both cuts then move up to 8 seconds to the edge of a sentence.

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

## What we tested

In December 2026, on real Brazilian streams. Small numbers, so read them as a first look, not a benchmark.

**Quality.** Two 30-minute stretches of recorded Twitch streams, 480p, with their original chat: one GTA stream (1,418 messages) and one reaction stream (2,786 messages). Picks were judged from frames, transcript and chat, not by watching with sound, and not by an audience.

| | Clips | Worth keeping | Notes |
|---|---|---|---|
| GTA stream | 3 | 2 | The dud was chat laughing at its own joke |
| Reaction stream | 5 | 5 | Two are neighbouring parts of the same bit |

**Live.** Two real morning streams, one for about 20 minutes (outside Docker, with a small stand-in for streamlink) and one for 24 minutes with the Docker setup above. Capture and chat stayed connected and memory stayed flat, but **neither produced a clip**. Both chats were quiet: the busier one had about 25 messages a minute and never more than 4 laughs in 5 seconds, and the detector asks for 5. So cutting a clip during a real stream has only been tested with a synthetic video played in real time.

<details>
<summary><b>Missed moments, captions and cost</b></summary>

- Of the five strongest spikes it skipped in each stream, two in total were good moments. Both made chat laugh for less than 10 seconds.
- No clip started or ended in the middle of a sentence, judging by the transcript.
- Portuguese captions were readable, but names, slang and words under loud game audio still come out wrong. Read them before posting.

**Cost.** On 4 cores of a busy home server, capturing a 720p60 channel used about 2% of one core and 100 MB of RAM. Each clip then took about 90 seconds to transcribe and render, with the 2 to 3.5 GB of RAM mentioned above while the model runs.

</details>

**Not tested.** Sessions longer than 30 minutes, several busy channels at once, macOS and Windows.

## Good to know

- It is a first cut, not an editor. Expect 35 to 80 second clips that a person still picks from and trims.
- Chat is what makes it work. In all our real streams, loudness alone opened no clip: streamers speak at a steady level over game audio.
- In a quiet chat (under about 30 messages a minute), expect few clips or none.
- `fit` leaves the facecam tiny on a phone. For most streams, set up `stack` once per channel.
- Live chat is not saved. To run a recording again with its chat, you need your own log.
- Files in `data/clips` and `data/outbox` are never deleted for you.
- Built-in live chat is Twitch only. For other sites, live detection uses loudness.
- In live mode, speech is used for captions but not for detection.
- The commands in `judge` and `transcribe` run in your shell. Treat `config.json` as code.
- Laughter and reaction words come in English, Portuguese and Spanish flavours. Add yours in `chatWords` and `lexicon`.

## What we learned

These come from running a private, much bigger version of this on real live streams:

- **Relative beats absolute.** A fixed "50 messages" threshold is wrong for every channel but one.
- **Chat volume is a poor judge.** Giveaways, raids and polls spike it too. Moments opened by laughter were kept far more often, so volume only reinforces.
- **One window is noise, two are a laugh.** Asking for three threw away the best scares and deaths, which are short.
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
