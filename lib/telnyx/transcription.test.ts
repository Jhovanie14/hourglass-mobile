import { describe, expect, it } from "vitest"
import {
  isTranscriptionEnabled,
  speakerForTrack,
  segmentFromEvent,
  transcriptionMode,
  transcriptionStartBody,
} from "./transcription"

describe("isTranscriptionEnabled", () => {
  it("is on when the env var is unset", () => {
    expect(isTranscriptionEnabled({})).toBe(true)
  })
  it("is on for any value other than the string false", () => {
    expect(isTranscriptionEnabled({ CALL_TRANSCRIPTION_ENABLED: "true" })).toBe(true)
    expect(isTranscriptionEnabled({ CALL_TRANSCRIPTION_ENABLED: "" })).toBe(true)
  })
  it("is off only for the exact string false", () => {
    expect(isTranscriptionEnabled({ CALL_TRANSCRIPTION_ENABLED: "false" })).toBe(false)
  })
})

describe("speakerForTrack", () => {
  it("maps the inbound call's inbound track to the contact (caller speaks)", () => {
    expect(speakerForTrack("inbound", "inbound")).toBe("contact")
  })
  it("maps the inbound call's outbound track to the agent", () => {
    expect(speakerForTrack("inbound", "outbound")).toBe("agent")
  })
  it("maps the outbound call's inbound track to the agent (agent speaks)", () => {
    expect(speakerForTrack("outbound", "inbound")).toBe("agent")
  })
  it("maps the outbound call's outbound track to the contact", () => {
    expect(speakerForTrack("outbound", "outbound")).toBe("contact")
  })
  it("returns null when the track is missing or unknown", () => {
    expect(speakerForTrack("inbound", undefined)).toBe(null)
    expect(speakerForTrack("outbound", "weird")).toBe(null)
  })
})

describe("segmentFromEvent", () => {
  const occurredAt = "2026-07-17T12:00:00.000Z"

  it("normalizes a final caller segment on an inbound call", () => {
    expect(
      segmentFromEvent(
        "inbound",
        {
          transcript: "Hello, I need help",
          confidence: 0.92,
          is_final: true,
          transcription_track: "inbound",
        },
        occurredAt
      )
    ).toEqual({
      speaker: "contact",
      transcript: "Hello, I need help",
      confidence: 0.92,
      occurred_at: occurredAt,
    })
  })

  it("flips attribution for outbound calls", () => {
    const row = segmentFromEvent(
      "outbound",
      { transcript: "Hi, this is Ellen Marketing", is_final: true, transcription_track: "inbound" },
      occurredAt
    )
    expect(row?.speaker).toBe("agent")
  })

  it("drops interim results", () => {
    expect(
      segmentFromEvent("inbound", { transcript: "partial", is_final: false }, occurredAt)
    ).toBe(null)
  })

  it("drops empty and whitespace-only transcripts", () => {
    expect(segmentFromEvent("inbound", { transcript: "", is_final: true }, occurredAt)).toBe(null)
    expect(segmentFromEvent("inbound", { transcript: "   ", is_final: true }, occurredAt)).toBe(null)
    expect(segmentFromEvent("inbound", undefined, occurredAt)).toBe(null)
  })

  it("treats a missing is_final as final (final-only engines omit it)", () => {
    const row = segmentFromEvent("inbound", { transcript: "hello" }, occurredAt)
    expect(row?.transcript).toBe("hello")
  })

  it("stores null speaker and confidence when absent", () => {
    const row = segmentFromEvent("inbound", { transcript: "hello", is_final: true }, occurredAt)
    expect(row?.speaker).toBe(null)
    expect(row?.confidence).toBe(null)
  })

  it("falls back to now when occurred_at is missing", () => {
    const row = segmentFromEvent("inbound", { transcript: "hello" }, undefined)
    expect(typeof row?.occurred_at).toBe("string")
    expect(Number.isNaN(Date.parse(row!.occurred_at))).toBe(false)
  })
})

describe("transcriptionMode", () => {
  it("defaults to the production config when the env var is unset", () => {
    expect(transcriptionMode({})).toBe("default")
  })
  it("reads the two diagnostic modes", () => {
    expect(transcriptionMode({ CALL_TRANSCRIPTION_MODE: "telnyx-single" })).toBe("telnyx-single")
    expect(transcriptionMode({ CALL_TRANSCRIPTION_MODE: "minimal" })).toBe("minimal")
  })
  it("falls back to default for unknown values (a typo must not change behaviour)", () => {
    expect(transcriptionMode({ CALL_TRANSCRIPTION_MODE: "" })).toBe("default")
    expect(transcriptionMode({ CALL_TRANSCRIPTION_MODE: "Minimal" })).toBe("default")
    expect(transcriptionMode({ CALL_TRANSCRIPTION_MODE: "whatever" })).toBe("default")
  })
})

describe("transcriptionStartBody", () => {
  it("default: Telnyx engine, whisper config, both tracks (today's production body)", () => {
    expect(transcriptionStartBody("default")).toEqual({
      transcription_engine: "Telnyx",
      transcription_engine_config: {
        transcription_engine: "Telnyx",
        language: "en",
        transcription_model: "openai/whisper-large-v3-turbo",
      },
      transcription_tracks: "both",
    })
  })

  it("telnyx-single: same engine and config, single track (isolates `both`)", () => {
    const body = transcriptionStartBody("telnyx-single")
    expect(body.transcription_engine).toBe("Telnyx")
    expect(body.transcription_engine_config).toMatchObject({
      transcription_model: "openai/whisper-large-v3-turbo",
    })
    expect(body.transcription_tracks).toBe("inbound")
  })

  it("minimal: no engine and no config, so Telnyx picks its own default", () => {
    const body = transcriptionStartBody("minimal")
    expect(body).toEqual({ transcription_tracks: "inbound" })
    expect("transcription_engine" in body).toBe(false)
    expect("transcription_engine_config" in body).toBe(false)
  })
})

// Added 2026-10-30 to cut the speech-to-text line on the Telnyx bill: 80% of
// it was outbound calls, and the rest was dominated by a few very long calls.
import { shouldTranscribeDirection, transcriptionCapReached } from "./transcription"

describe("shouldTranscribeDirection", () => {
  it("transcribes inbound calls by default", () => {
    expect(shouldTranscribeDirection("inbound", {})).toBe(true)
  })
  it("does not transcribe outbound calls by default", () => {
    expect(shouldTranscribeDirection("outbound", {})).toBe(false)
  })
  it("transcribes outbound calls only when explicitly switched on", () => {
    expect(shouldTranscribeDirection("outbound", { CALL_TRANSCRIPTION_OUTBOUND: "true" })).toBe(true)
    expect(shouldTranscribeDirection("outbound", { CALL_TRANSCRIPTION_OUTBOUND: "yes" })).toBe(false)
  })
})

describe("transcriptionCapReached", () => {
  const startedAt = "2026-10-30T10:00:00.000Z"
  const minutesLater = (m: number) => new Date(Date.parse(startedAt) + m * 60_000).toISOString()

  it("is not reached before the default 10 minutes", () => {
    expect(transcriptionCapReached({ startedAt, at: minutesLater(9.9), env: {} })).toBe(false)
  })
  it("is reached once the call passes the default 10 minutes", () => {
    expect(transcriptionCapReached({ startedAt, at: minutesLater(10.1), env: {} })).toBe(true)
  })
  it("honours a custom cap from the env", () => {
    const env = { CALL_TRANSCRIPTION_MAX_MINUTES: "3" }
    expect(transcriptionCapReached({ startedAt, at: minutesLater(2.9), env })).toBe(false)
    expect(transcriptionCapReached({ startedAt, at: minutesLater(3.1), env })).toBe(true)
  })
  it("never caps when the env sets 0", () => {
    const env = { CALL_TRANSCRIPTION_MAX_MINUTES: "0" }
    expect(transcriptionCapReached({ startedAt, at: minutesLater(600), env })).toBe(false)
  })
  it("falls back to the default cap on a value that is not a number", () => {
    const env = { CALL_TRANSCRIPTION_MAX_MINUTES: "ten" }
    expect(transcriptionCapReached({ startedAt, at: minutesLater(10.1), env })).toBe(true)
  })
  it("cannot be reached when the call has no start time yet", () => {
    expect(transcriptionCapReached({ startedAt: null, at: minutesLater(60), env: {} })).toBe(false)
  })
})
