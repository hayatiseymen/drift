import { describe, expect, it } from "vitest";
import {
  decodeControlMessage,
  encodeControlMessage,
  ProtocolError,
  type ControlMessage,
} from "./protocol";

const SAMPLE_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("protocol", () => {
  it("encodes and decodes all valid control message variants", () => {
    const messages: ControlMessage[] = [
      {
        kind: "offer-file",
        id: "file-1",
        name: "photo.heic",
        size: 123456,
        type: "image/heic",
        lastModified: 1700000000000,
      },
      { kind: "accept", id: "file-1" },
      { kind: "reject", id: "file-1" },
      { kind: "file-end", id: "file-1", sha256: SAMPLE_SHA256 },
      { kind: "result", id: "file-1", ok: true },
      { kind: "result", id: "file-1", ok: false },
      { kind: "cancel", id: "file-1" },
    ];

    for (const msg of messages) {
      const encoded = encodeControlMessage(msg);
      const decoded = decodeControlMessage(encoded);
      expect(decoded).toEqual(msg);
    }
  });

  it("allows empty file size and empty mime type in offer-file", () => {
    const msg: ControlMessage = {
      kind: "offer-file",
      id: "empty-1",
      name: "empty.bin",
      size: 0,
      type: "",
      lastModified: 0,
    };
    expect(decodeControlMessage(encodeControlMessage(msg))).toEqual(msg);
  });

  it("rejects malformed JSON and non-object payloads", () => {
    expect(() => decodeControlMessage("{bad json")).toThrow(ProtocolError);
    expect(() => decodeControlMessage("null")).toThrow(ProtocolError);
    expect(() => decodeControlMessage("[]")).toThrow(ProtocolError);
    expect(() => decodeControlMessage('"hello"')).toThrow(ProtocolError);
  });

  it("rejects unknown message kinds or missing id", () => {
    expect(() =>
      decodeControlMessage(JSON.stringify({ kind: "ping", id: "1" })),
    ).toThrow(ProtocolError);
    expect(() =>
      decodeControlMessage(JSON.stringify({ kind: "accept", id: "" })),
    ).toThrow(ProtocolError);
    expect(() =>
      decodeControlMessage(JSON.stringify({ kind: "accept" })),
    ).toThrow(ProtocolError);
  });

  it("rejects invalid offer-file fields", () => {
    expect(() =>
      decodeControlMessage(
        JSON.stringify({
          kind: "offer-file",
          id: "1",
          name: "",
          size: 10,
          type: "text/plain",
          lastModified: 1,
        }),
      ),
    ).toThrow(ProtocolError);

    expect(() =>
      decodeControlMessage(
        JSON.stringify({
          kind: "offer-file",
          id: "1",
          name: "a.txt",
          size: -1,
          type: "text/plain",
          lastModified: 1,
        }),
      ),
    ).toThrow(ProtocolError);

    expect(() =>
      decodeControlMessage(
        JSON.stringify({
          kind: "offer-file",
          id: "1",
          name: "a.txt",
          size: 1.5,
          type: "text/plain",
          lastModified: 1,
        }),
      ),
    ).toThrow(ProtocolError);
  });

  it("rejects invalid sha256 in file-end and non-boolean ok in result", () => {
    expect(() =>
      decodeControlMessage(
        JSON.stringify({ kind: "file-end", id: "1", sha256: "not-a-hash" }),
      ),
    ).toThrow(ProtocolError);

    expect(() =>
      decodeControlMessage(
        JSON.stringify({
          kind: "file-end",
          id: "1",
          sha256: SAMPLE_SHA256.toUpperCase(),
        }),
      ),
    ).toThrow(ProtocolError);

    expect(() =>
      decodeControlMessage(
        JSON.stringify({ kind: "result", id: "1", ok: "yes" }),
      ),
    ).toThrow(ProtocolError);
  });
});
