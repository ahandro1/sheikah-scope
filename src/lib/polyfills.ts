/**
 * Hermes's native TextDecoder supports only UTF-8. fast-png constructs a
 * latin1 TextDecoder at module top level (lib/helpers/text.js), which throws
 * `RangeError: Unknown encoding: latin1` at import time on Hermes and
 * prevents the app entry from registering.
 *
 * This wraps the global TextDecoder: latin1-family labels get a pure-JS
 * decoder (in latin1, char code === byte value), every other label delegates
 * to the native implementation.
 *
 * MUST be imported first in index.ts, before any module that (transitively)
 * imports fast-png.
 */

const LATIN1_LABELS = new Set([
  'latin1',
  'iso-8859-1',
  'iso8859-1',
  'iso88591',
  'l1',
  'ascii',
  'us-ascii',
]);

function toBytes(input?: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (!input) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(input);
}

function installTextDecoderPolyfill(): void {
  const NativeTextDecoder = globalThis.TextDecoder;
  if (!NativeTextDecoder) return; // nothing sane to wrap; fail loudly later

  try {
    // If the native decoder already handles latin1 (e.g. Node during tests),
    // leave it alone.
    new NativeTextDecoder('latin1');
    return;
  } catch {
    // Hermes: fall through and install the wrapper.
  }

  class Latin1CapableTextDecoder {
    readonly encoding: string;
    readonly fatal: boolean = false;
    readonly ignoreBOM: boolean = false;
    private readonly native: TextDecoder | null;

    constructor(label = 'utf-8', options?: TextDecoderOptions) {
      const normalized = String(label).trim().toLowerCase();
      if (LATIN1_LABELS.has(normalized)) {
        this.native = null;
        this.encoding = 'iso-8859-1';
      } else {
        this.native = new NativeTextDecoder(label, options);
        this.encoding = this.native.encoding;
      }
    }

    decode(input?: ArrayBuffer | ArrayBufferView): string {
      if (this.native) return this.native.decode(input);
      const bytes = toBytes(input);
      let out = '';
      for (let i = 0; i < bytes.length; i++) {
        out += String.fromCharCode(bytes[i]);
      }
      return out;
    }
  }

  (globalThis as { TextDecoder: unknown }).TextDecoder = Latin1CapableTextDecoder;
}

installTextDecoderPolyfill();
