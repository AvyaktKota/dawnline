# Setup guide

This walks through running your own Dawnline. Plan on about an hour and a half
the first time. You need a US phone number to be called on, a GitHub account,
and a card for Telnyx. Everything deploys from GitHub, so there's nothing to
install on your computer.

## 1. Make your own private copy

Click **Use this template** at the top of the [repo](https://github.com/AvyaktKota/dawnline) and make the new repo **private**.
Your copy will hold transcripts of your calls.

Edit `config.toml`: your name, time zone, the daily call time, and the words
you'll say on calls (names of places, classes, your workplace).

## 2. Accounts and keys

Put every key in your copy's **Settings > Secrets and variables > Actions >
New repository secret**. Never in code, chat or a doc.

| Account | What to do | Secrets |
| --- | --- | --- |
| [LiveKit Cloud](https://cloud.livekit.io) | Create a project. Settings > API keys > create a key. Note the **SIP URI** on the Settings page too. Speech-to-text and the voice run on LiveKit Inference, billed to this account. | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` |
| [Anthropic Console](https://console.anthropic.com) | Create an API key and set a low monthly spend limit. | `ANTHROPIC_API_KEY` |
| [Cloudflare](https://dash.cloudflare.com/sign-up) (free) | My Profile > API Tokens > Create Token > **Edit Cloudflare Workers** template. Your account ID is on the Workers & Pages overview. | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| GitHub | [New fine-grained token](https://github.com/settings/personal-access-tokens/new): only your copy, **Contents: Read and write**. The agent and the dialer use it to read your settings and save results. | `REPO_TOKEN` |
| You | Your phone number, the only number it will ever call or answer. | `MY_PHONE` (like `+15551234567`) |

Optional: `DEEPGRAM_API_KEY` to use your own Deepgram account for speech-to-text
instead of LiveKit Inference, and `ELEVEN_API_KEY` to use an ElevenLabs voice
(see Settings).

## 3. Telnyx phone number

1. Sign up at [telnyx.com](https://telnyx.com) and upgrade the account level
   until you can buy numbers and add billing (LiveKit needs a paid-level account).
2. Buy a local US number. Save it as the secret `AGENT_NUMBER`.
3. **Outbound Voice Profile:** destinations US only, and a small daily spend
   limit (a few cents is plenty).
4. **SIP connection** (Real-Time Communications > Voice > SIP Trunking > Add):
   - Type **FQDN**, pointing at your LiveKit SIP URI host (the part after
     `sip:`), port 5060.
   - Outbound authentication: **Credentials**. Pick a username and a long
     password and save them as `TELNYX_SIP_USER` and `TELNYX_SIP_PASSWORD`.
   - Outbound tab: choose your Outbound Voice Profile.
   - Inbound: **Destination number format +E.164** and **Origination number
     format +E.164**. Codecs: G.711U and G.722 on, G.729 off.
5. My Numbers: assign your number to this connection.

## 4. Deploy and wire the phone

In your copy's **Actions** tab, run these workflows in order:

1. **Deploy agent.** The first run creates the agent on LiveKit Cloud and
   commits `livekit.toml`. After that it redeploys by itself whenever you
   commit a change to the agent's code or `config.toml`.
2. **Phone setup (one time).** Creates the LiveKit trunks for calls in both
   directions.
3. **Deploy dialer.** Puts the dialer on Cloudflare. Within a minute it writes
   `ops/dialer.json` to your copy, which is how you know it's running.
4. **Practice call (browser).** Optional: talk to it in LiveKit's Agent
   Console (cloud.livekit.io > your project > Agents > Console) before using
   the phone.
5. **Test call (phone).** Adds a wake-up call two minutes out. Say yes to end it.

On your phone, save the Telnyx number as a contact (we name it after the
assistant, **Claude** by default). On iPhone, turn on **Emergency Bypass** for
it (contact > Edit > Ringtone) so it rings through silent mode and Sleep focus.

## 5. Wake-up calls

The daily call is `time` in `config.toml` `[wake_call]`; the dialer reads it
every minute. For one-off wake-up calls, call the agent and say "wake me up at
6:30 tomorrow", or add one to `alarm.toml`:

```toml
[[alarm]]
date = "2026-12-24"
time = "06:30"
until = "07:15"       # keep calling until then, unless you say yes
retry_minutes = 1
```

## 6. The brief and the planner (optional)

With `style = "normal"` in `[wake_call]`, the morning call reads you your day
and asks what you'll do with your free time. That needs the two scheduled tasks
in [docs/scheduled-tasks.md](scheduled-tasks.md). Without the brief, the call
still works; it just says it doesn't have your schedule.

## Calling it

Call the Telnyx number from your phone any time. It only picks up for
`MY_PHONE`. Ask about your day, think something through, or set and cancel
wake-up calls. Anything else (a reminder, a calendar event) is written down
for the planner, never acted on during the call.

## Settings

`config.toml` holds your name, time zone, the daily call and its rules, the
voice, speech hints, and what the assistant calls itself (`[assistant]`).
`[wake_call]` and `[voice]` take effect on the next call; the rest redeploys
the agent by itself when you commit it.

Off switch: `calls_enabled = false` in `[wake_call]`. Within a minute, nothing calls.

**Voice.** Any [LiveKit Inference voice](https://docs.livekit.io/agents/models/tts/)
works with no extra account. The default is Cartesia Sonic; browse its voices
at [play.cartesia.ai/voices](https://play.cartesia.ai/voices) and put a voice's
ID in `[voice] voice`. To use ElevenLabs instead, add the `ELEVEN_API_KEY` secret
and set `eleven_voice`.

Repo **variables** (Settings > Secrets and variables > Actions > Variables)
change the rest; run **Deploy agent** afterwards.

| Variable | Default | What it does |
| --- | --- | --- |
| `INTERRUPTIONS` | `on` | `off` = the agent never stops talking when it hears sound |
| `NOISE_CANCELLATION` | `on` | background-voice filter on your side of the call |
| `CALL_HOURS` | `0-24` | hours it may dial, e.g. `6-23` |
| `PHONE_CODECS` | `PCMU` | audio format offered to Telnyx (run Phone setup after changing) |

## Troubleshooting

These all happened while building it.

| Symptom | Fix |
| --- | --- |
| No calls at all | Look at `ops/dialer.json`: its log says what it last did and why. If the file isn't there, run **Deploy dialer** and check that the `REPO_TOKEN` secret can write to your copy. |
| The phone never rings, but `calls/` says `voicemail` | Your phone is blocking or silencing the number. Unblock it, and allow it through Sleep focus. |
| Choppy, stuttering audio on the phone (smooth in the browser) | Keep `PHONE_CODECS` at `PCMU` and re-run Phone setup. |
| Calling the number says "cannot be completed as dialed"; Telnyx shows `404 No trunk found` | Set both Inbound number formats to **+E.164** in Telnyx. |
| Telnyx `407` in the call log | Normal: it's the password challenge before the call connects. |
| The voice isn't the one you picked | Check the transcript's `Voice error:` line. A wrong voice ID or model shows up there. For ElevenLabs, free plans can't use Voice Library voices through the API. |
| It keeps mishearing a place or name | Add it to `keyterms` in `config.toml`, and to `hints` with what it got heard as. |
| Background noise cuts the agent off | Keep `NOISE_CANCELLATION` on; the interruption model already ignores short sounds. |
| Long pause before it answers | Check the "replied in" times in the transcript; the agent already turns extended thinking off. |

Every transcript ends up in `transcripts/` with a Diagnostics line
(interruptions, voice fallbacks) and a Voice error line, and every wake call's
result in `calls/`. The dialer logs what it did in `ops/dialer.json`.
