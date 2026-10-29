import { describe, it, expect, vi, beforeEach } from "vitest"

// vi.mock is hoisted above imports, so the spies it references must come from
// vi.hoisted (also hoisted) — a plain `const dial = vi.fn()` would be in the
// temporal dead zone when the factory runs.
const { dial, hangup, startTranscription, stopTranscription } = vi.hoisted(() => ({
  dial: vi.fn(),
  hangup: vi.fn(),
  startTranscription: vi.fn(),
  stopTranscription: vi.fn(),
}))
vi.mock("./client", () => ({
  getTelnyxClient: () => ({ calls: { dial, actions: { hangup, startTranscription, stopTranscription } } }),
  withRetry: (fn: () => unknown) => fn(),
}))

import {
  dialAgentLeg,
  hangupLeg,
  startCallTranscription,
  stopCallTranscription,
} from "./voice-orchestrator"
import { decodeClientState } from "./client-state"

beforeEach(() => {
  dial.mockReset()
  hangup.mockReset()
  startTranscription.mockReset()
  stopTranscription.mockReset()
  process.env.TELNYX_VOICE_APP_ID = "app-1"
  delete process.env.CALL_TRANSCRIPTION_MODE
})

describe("dialAgentLeg", () => {
  it("dials the agent's own SIP username and returns the new leg id", async () => {
    dial.mockResolvedValue({ data: { call_control_id: "b-leg-1" } })

    const legId = await dialAgentLeg({
      aLegId: "a-1",
      callId: "call-1",
      didNumber: "+18326501126",
      callerNumber: "+15551234567",
      lineLabel: "Bucket Baddie",
      sipUsername: "gencredXYZ",
      userId: "user-1",
    })

    expect(legId).toBe("b-leg-1")
    const arg = dial.mock.calls[0][0]
    expect(arg.to).toBe("sip:gencredXYZ@sip.telnyx.com")
    expect(arg.from).toBe("+18326501126")
    expect(arg.connection_id).toBe("app-1")
    expect(decodeClientState(arg.client_state)).toEqual({
      role: "agent",
      aLegId: "a-1",
      callId: "call-1",
      userId: "user-1",
    })
  })

  it("carries the caller and the line it came in on as custom SIP headers", async () => {
    dial.mockResolvedValue({ data: { call_control_id: "b-leg-1" } })

    await dialAgentLeg({
      aLegId: "a-1",
      callId: "call-1",
      didNumber: "+18322198320",
      callerNumber: "+15551234567",
      lineLabel: "The Launch Pad",
      sipUsername: "gencredXYZ",
      userId: "user-1",
    })

    expect(dial.mock.calls[0][0].custom_headers).toEqual([
      { name: "X-Caller-Number", value: "+15551234567" },
      { name: "X-Line-Label", value: "The Launch Pad" },
      { name: "X-Line-Number", value: "+18322198320" },
    ])
  })
})

describe("hangupLeg", () => {
  it("hangs up the given call_control_id", async () => {
    hangup.mockResolvedValue({})
    await hangupLeg("b-leg-9")
    expect(hangup).toHaveBeenCalledWith("b-leg-9", expect.objectContaining({}))
  })
})

describe("startCallTranscription", () => {
  it("starts Telnyx-engine transcription of both tracks on the given leg", async () => {
    startTranscription.mockResolvedValue({})

    await startCallTranscription("a-leg-9")

    expect(startTranscription).toHaveBeenCalledTimes(1)
    const [legId, body] = startTranscription.mock.calls[0]
    expect(legId).toBe("a-leg-9")
    expect(body.transcription_engine).toBe("Telnyx")
    expect(body.transcription_tracks).toBe("both")
    expect(body.transcription_engine_config).toMatchObject({
      transcription_engine: "Telnyx",
      language: "en",
      transcription_model: "openai/whisper-large-v3-turbo",
    })
    expect(typeof body.command_id).toBe("string")
  })

  it("honours the temporary CALL_TRANSCRIPTION_MODE bisect flag", async () => {
    startTranscription.mockResolvedValue({})
    process.env.CALL_TRANSCRIPTION_MODE = "minimal"

    await startCallTranscription("a-leg-9")

    const [, body] = startTranscription.mock.calls[0]
    expect(body.transcription_engine).toBeUndefined()
    expect(body.transcription_engine_config).toBeUndefined()
    expect(body.transcription_tracks).toBe("inbound")
    expect(typeof body.command_id).toBe("string")
  })

  it("isolates the `both` track suspect without dropping the engine config", async () => {
    startTranscription.mockResolvedValue({})
    process.env.CALL_TRANSCRIPTION_MODE = "telnyx-single"

    await startCallTranscription("a-leg-9")

    const [, body] = startTranscription.mock.calls[0]
    expect(body.transcription_engine).toBe("Telnyx")
    expect(body.transcription_tracks).toBe("inbound")
  })
})

describe("stopCallTranscription", () => {
  it("issues transcription_stop on the leg with an idempotency key", async () => {
    stopTranscription.mockResolvedValue({})

    await stopCallTranscription("a-leg-9")

    expect(stopTranscription).toHaveBeenCalledTimes(1)
    const [legId, body] = stopTranscription.mock.calls[0]
    expect(legId).toBe("a-leg-9")
    expect(typeof body.command_id).toBe("string")
  })
})
