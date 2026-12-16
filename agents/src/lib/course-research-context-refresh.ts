// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

interface HistoryPacket {
  note: string;
  exposure: string | undefined;
}

/** One replaceable history snapshot per voice session. Transport acceptance
 * is only enqueueing, never evidence that the model applied the context.
 * Retries run on existing refresh/idle events; this owns no timer or polling.
 */
export class CourseResearchContextRefresh {
  #language: string;
  #epoch = {};
  #lastEnqueued: string | undefined;
  #pending: HistoryPacket | null = null;
  #sending = false;

  constructor(language: string) {
    this.#language = language;
  }

  /** The snapshot already present in connect-time instructions. */
  seed(exposure: string | undefined): void {
    this.#lastEnqueued = exposure;
    this.#pending = null;
  }

  /** Preserve known facts in rebuilt instructions too (e.g. mutable realtime
   * transports). A successful empty read always wins over retained history. */
  preserveOnUnavailable(language: string, exposure: string | undefined): string | undefined {
    if (exposure !== undefined || language !== this.#language) return exposure;
    return this.#pending?.exposure ?? this.#lastEnqueued;
  }

  switchLanguage(language: string): void {
    const hadHistory = Boolean(this.#lastEnqueued || this.#pending);
    this.#language = language;
    this.#epoch = {};
    this.#lastEnqueued = undefined;
    this.#pending = hadHistory
      ? {
          exposure: undefined,
          note: `[COACH] Course history scope is now ${JSON.stringify(language)}. Suspend all earlier course history, including initial instructions, until a snapshot for this language scope is available. No new history snapshot is available yet. Private context; do not acknowledge.`,
        }
      : null;
  }

  observe(exposure: string | undefined): void {
    // Unavailable/timeout must not erase either known or pending context.
    if (exposure === undefined) return;
    if (
      !this.#sending &&
      (exposure === this.#lastEnqueued ||
        (exposure === '' && this.#lastEnqueued === undefined && !this.#pending))
    ) {
      this.#pending = null;
      return;
    }
    if (this.#pending?.exposure === exposure) return;
    this.#pending = {
      exposure,
      note: `[COACH] Replace all earlier course history, including initial instructions, with this snapshot for ${JSON.stringify(this.#language)}. Private context; do not acknowledge. ${exposure || 'No confirmed course exposure remains. Retract earlier course-exposure claims; this says nothing about demonstrated ability.'}`,
    };
  }

  async flush(send: (note: string) => Promise<boolean>): Promise<void> {
    if (this.#sending || !this.#pending) return;
    const packet = this.#pending;
    const epoch = this.#epoch;
    this.#sending = true;
    try {
      if ((await send(packet.note)) && epoch === this.#epoch) {
        this.#lastEnqueued = packet.exposure;
        if (this.#pending === packet) this.#pending = null;
      }
    } finally {
      this.#sending = false;
    }
  }
}
