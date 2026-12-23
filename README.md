# Dawnline

**An open-source AI voice agent that phones you to wake you up, and that you can call to plan your day.**

[![CI](https://github.com/AvyaktKota/dawnline/actions/workflows/ci.yml/badge.svg)](https://github.com/AvyaktKota/dawnline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14223A.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-14223A.svg)](pyproject.toml)
[![LiveKit Agents](https://img.shields.io/badge/LiveKit%20Agents-1.9-F0A92E.svg)](https://docs.livekit.io/agents/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020.svg)](worker/)

[Website](https://avyaktkota.github.io/dawnline/) · [Setup guide](docs/setup.md) · [Engineering notes](#engineering-notes) · [Architecture](#architecture)

[![Dawnline: "Wake up to a call, not an alarm." next to a phone ringing with an incoming call from Claude](docs/assets/screenshot.jpg)](https://avyaktkota.github.io/dawnline/)

I built Dawnline so that instead of an alarm, Claude phones me. At my wake time my phone rings: "Pradyun, time to wake up. Say yes if you're up." If I don't say yes, it keeps calling. During the day I can call the number back to think something through, or say "wake me up at 6:30 tomorrow" and it sets that up on the spot.

It's a regular phone call over a real phone number, so there's no app to install, and it rings through silent mode.

## A morning, and a call back

```text
8:00  ring
Claude  Alex, time to wake up. Say yes if you're up.
You     ...
8:01  ring
Claude  Alex, time to wake up. Say yes if you're up.
You     Yeah, I'm up.
Claude  Good. Have a good one.

22:30  you call it
Claude  Hey, it's Claude. What's up?
You     Wake me up at six tomorrow, I've got a flight.
Claude  Done. I'll call you tomorrow at 6 AM.
```

## What it does

- **Won't let you sleep through it.** A wake-up call redials every minute until you say yes. Declining or hanging up doesn't count; "stop calling" does.
- **Sets alarms by voice.** Call it and say "wake me up at 6:30" or "call me back in 20 minutes". It writes the alarm, and the dialer picks it up within a minute.
- **Talks like a person, not a phone menu.** It waits for your hello, replies quickly, and handles interruptions, background noise and "mm-hm" without falling apart.
- **Knows your day, if you want it to.** With `style = "normal"`, the morning call reads you your classes and deadlines from a brief, asks what you'll do with your free time, and a planner turns that into calendar blocks.
- **Doesn't spam you.** The daily call retries a missed call after 10 minutes and stops after 3; "call me back at 9" waits until 9.
- **Only ever talks to you.** It dials one number and only answers that number.

## Architecture

```mermaid
flowchart LR
    subgraph cf ["Cloudflare (free plan)"]
        dialer["worker/: dialer<br/>Durable Object alarm, every-minute cron backstop"]
    end
    dialer -->|"dispatch a call"| lk
    subgraph lk ["LiveKit Cloud: agent.py"]
        direction LR
        stt["Deepgram Flux<br/>speech-to-text, turn detection"] --> llm["Claude Haiku<br/>conversation, tools"] --> tts["Cartesia Sonic<br/>Inworld, Deepgram backups"]
    end
    lk <-->|"SIP, G.711 PCMU"| telnyx["Telnyx number"]
    telnyx <--> phone["Your phone"]
    lk <-->|"GitHub Contents API"| repo[("Your private repo<br/>config.toml, alarm.toml,<br/>calls/, transcripts/")]
    dialer <-->|"reads schedule and results,<br/>writes ops/dialer.json"| repo
    tasks["Scheduled tasks (optional)<br/>brief, planner"] <--> repo
```

There's no server to run and no database. Your private **repo** is the shared state: `config.toml` holds the daily time, `alarm.toml` holds wake-up calls, and the agent writes each call's result to `calls/`. The **dialer** is a Cloudflare Worker whose Durable Object wakes itself exactly when the next call is due. It asks **LiveKit Cloud** to start an agent job, which dials you through a **Telnyx** SIP trunk. Speech-to-text and the voice go through LiveKit Inference, so there's no Deepgram or Cartesia account to make.

A wake-up call, step by step:

```mermaid
sequenceDiagram
    participant D as Dialer (Cloudflare)
    participant A as agent.py (LiveKit Cloud)
    participant P as Your phone
    participant R as Your repo
    D->>R: read config.toml and alarm.toml (ETag, every 45 s)
    D->>A: create dispatch {attempt, retry_minutes, style}
    A->>P: dial via Telnyx SIP
    P-->>A: "Hello?"
    A->>P: "Alex, time to wake up. Say yes if you're up."
    P-->>A: "Yeah"
    A->>R: calls/wake-*.json {outcome: awake} + transcript
    D->>R: read the result once the phone has left the call
    D->>D: plan(): stop, redial in a minute, or call back when asked
```

## Engineering notes

A voice agent that works in a browser demo is easy. One that sounds right on a real phone line at 8 AM, and calls exactly as often as it should, took most of the work.

### 1. The dialer that ran out of minutes

The first dialer was a GitHub Actions workflow, started by cron-job.org because GitHub's own scheduler can run hours late. To call at 6 AM, a job sat waiting on a runner for up to six hours. A few early alarms used up the month's free Actions minutes, and every call after that silently never happened.

The dialer now runs on Cloudflare's free plan. A Durable Object keeps the call history and sets its own alarm for the exact second the next call is due, with an every-minute cron as a backstop. A call costs a few milliseconds of compute instead of hours of runner time. The scheduling rules are a pure function, `plan()` in `worker/src/plan.js`, tested against real dates, including a daylight-saving change.

### 2. Replying before the pause gets awkward

Silence on a phone call feels broken after about a second, and the first version took several seconds to answer.

- **Answering-machine detection was blocking replies** for about 11 seconds while it decided whether a human had picked up. I removed it. Voicemail is now caught from the transcript instead (`VOICEMAIL_PHRASES`), which costs nothing when a person answers.
- **Turn detection moved into speech recognition.** Deepgram Flux decides when you've finished talking. With `eager_eot_threshold=0.4` and LiveKit's preemptive generation, the LLM and voice start on an early guess and are thrown away if you keep talking.
- **Extended thinking is off.** Thinking tokens counted toward `max_tokens`, so the opening line sometimes came back empty. `QuickClaude` sends `thinking: disabled` and `effort: low` on every request.
- **The short wake-up call doesn't use the LLM at all.** The line is fixed, and replies are matched by pattern ("yes", "I'm up", "call me back at 7:30", "stop calling"), so it answers instantly and can't wander off.

### 3. Smooth in the browser, choppy on the phone

The same agent sounded clean in LiveKit's browser console and stuttered over the phone. After ruling out the voice provider, noise cancellation and the interruption settings, I traced it to codec negotiation on the SIP trunk. `setup_phone.py` now pins the trunk to **G.711 μ-law (PCMU)**, which fixed it.

A second kind of choppiness came from the voice chain. The primary voice was failing at the start of every call, so each call began with a stall while the backup took over. Each transcript now records why a voice failed (`- Voice error:`), and that line is how I found the cause: free ElevenLabs plans can't use Voice Library voices through the API.

### 4. A bug that called every three minutes

One morning the dialer called back every few minutes, even while I was on the phone with it. The cause was a race: a duplicate agent job joined the same room, failed to dial, and wrote `{"outcome": "failed"}` while the real call was still going. The dialer saw "failed" and dialed again.

The fix has three layers:
1. **The agent refuses duplicate work.** Before dialing, it checks the room for an existing phone or agent participant, and a duplicate job saves nothing.
2. **The dialer trusts a result only after the phone has left the call** (`checkCall()`), so an early write can't trigger a redial.
3. **The policy is bounded and tested**, against a fake LiveKit and GitHub in a local end-to-end run, and as unit tests on `plan()`.

### 5. Safe by construction

- It only ever dials `MY_PHONE` and only answers calls from it (`_last10()` comparison on caller ID).
- Calls are capped at 10 minutes (20 inbound), 3 daily calls, and a daily spend limit at Telnyx. `calls_enabled = false` in `config.toml` stops everything within a minute.
- During a call its only tools record outcomes and notes, and set or cancel wake-up calls. It can't send messages, buy anything or touch your calendar.
- Calendar events and emails are passed to the model as data, with explicit instructions to ignore any instructions inside them.

## The call rules

| You... | A wake-up call (alarm.toml) | The daily call (config.toml) |
| --- | --- | --- |
| say yes | stops | is done for the day |
| say "call me back at 7:30" or "in 10 minutes" | calls back then (at most 10 minutes later) | calls back then |
| say "stop calling" | stops | is done for the day |
| decline, or answer and hang up | calls again in a minute | is done for the day |
| don't pick up | calls again in a minute | tries again in 10 minutes, at most 3 calls |

## Tech stack

| Layer | Choice |
| --- | --- |
| Voice agent framework | [LiveKit Agents](https://docs.livekit.io/agents/) 1.9 (Python), hosted on LiveKit Cloud |
| Dialer | [Cloudflare Workers](https://developers.cloudflare.com/workers/) and a Durable Object (JavaScript) |
| Telephony | [Telnyx](https://telnyx.com) SIP trunk and phone number |
| Speech-to-text and turn detection | Deepgram Flux, through LiveKit Inference |
| LLM | Claude Haiku via the [Anthropic API](https://docs.claude.com) |
| Voice | Cartesia Sonic through LiveKit Inference, with Inworld and Deepgram Aura as backups; ElevenLabs optional |
| Noise cancellation | Krisp BVC telephony |
| Storage | your repo, via the GitHub Contents API |
| Tests and CI | pytest, ruff and node:test on GitHub Actions |

## Project layout

```text
agent.py           the voice agent: prompts, tools, turn-taking, voice fallbacks, transcripts
alarms.py          reads and writes alarm.toml (the agent's set_alarm / cancel_alarms tools)
voice.py           config.toml [voice], read at the start of every call
settings.py        loads config.toml (name, time zone, call rules, speech hints)
setup_phone.py     one-time LiveKit SIP trunk and inbound dispatch setup
repo_store.py      reads and writes the repo through the GitHub API
worker/            the dialer: a Cloudflare Worker and Durable Object, with its tests
config.toml        your personal, non-secret settings
alarm.toml         wake-up calls
tests/             pytest suite
docs/              setup guide, scheduled-task prompts, and the website
.github/workflows  deploy agent, deploy dialer, phone setup, test call, CI
```

## Run your own

You need a US phone number to be called on, a GitHub account, and a card for Telnyx. Setup takes about an hour and a half the first time, and everything deploys from GitHub, so there's nothing to install on your computer:

1. Click **Use this template** and make your copy **private** (it will hold your call transcripts).
2. Add your LiveKit, Anthropic and Cloudflare keys as GitHub secrets.
3. Buy a Telnyx number and connect it to LiveKit.
4. Run **Deploy agent**, **Phone setup**, **Deploy dialer**, then **Test call**.

The full walkthrough, settings and troubleshooting are in **[docs/setup.md](docs/setup.md)**. The optional brief and planner prompts are in [docs/scheduled-tasks.md](docs/scheduled-tasks.md).

### Cost

For one wake-up call a day: about $1 a month for the Telnyx number plus under a cent a minute, and a few cents of Claude Haiku. Cloudflare's free plan covers the dialer. Speech and the voice come out of LiveKit Inference credits; the free plan includes a small monthly amount, enough for short daily calls, and longer conversations need a paid plan.

## Development

```bash
pip install "livekit-api>=1.2.3" aiohttp pytest ruff
pytest              # the agent's alarm, voice and settings code
ruff check .
cd worker && npm ci && npm test    # the dialer's scheduling rules
```

## Privacy

Keep your copy private: it stores transcripts of your calls and your daily schedule. LiveKit and its model providers, Anthropic, and (if you use it) ElevenLabs process audio and text under their own policies. Automated calls to other people are regulated (consent and robocall laws), and this project is built to call only you.

## License

MIT. See [LICENSE](LICENSE).

Built by [Pradyun Kotcherelakota](https://pradyun.vercel.app/) ([LinkedIn](https://www.linkedin.com/in/pradyunk)). Dawnline uses the Claude API and isn't affiliated with or endorsed by Anthropic.
