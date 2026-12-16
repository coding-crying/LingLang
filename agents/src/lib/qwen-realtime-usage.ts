// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

export interface QwenRealtimeUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: {
    text_tokens?: number;
    audio_tokens?: number;
  };
  output_tokens_details?: {
    text_tokens?: number;
    audio_tokens?: number;
  };
}

export interface QwenRealtimeCostEstimate {
  inputTextUsd: number;
  inputAudioUsd: number;
  outputTextUsd: number;
  outputAudioUsd: number;
  totalUsd: number;
}

const PER_MILLION = 1_000_000;
const INPUT_TEXT_USD_PER_M = 0.23;
const INPUT_AUDIO_USD_PER_M = 0.93;
const OUTPUT_TEXT_USD_PER_M = 0.7;
const OUTPUT_AUDIO_USD_PER_M = 1.87;

function dollars(tokens: number, usdPerMillion: number): number {
  return (tokens / PER_MILLION) * usdPerMillion;
}

export function estimateQwenRealtimeCostUsd(
  usage: QwenRealtimeUsage | null | undefined,
): QwenRealtimeCostEstimate {
  const inputText = usage?.input_tokens_details?.text_tokens ?? 0;
  const inputAudio = usage?.input_tokens_details?.audio_tokens ?? 0;
  const outputText = usage?.output_tokens_details?.text_tokens ?? 0;
  const outputAudio = usage?.output_tokens_details?.audio_tokens ?? 0;

  const inputTextUsd = dollars(inputText, INPUT_TEXT_USD_PER_M);
  const inputAudioUsd = dollars(inputAudio, INPUT_AUDIO_USD_PER_M);
  const outputTextUsd = dollars(outputText, OUTPUT_TEXT_USD_PER_M);
  const outputAudioUsd = dollars(outputAudio, OUTPUT_AUDIO_USD_PER_M);

  return {
    inputTextUsd,
    inputAudioUsd,
    outputTextUsd,
    outputAudioUsd,
    totalUsd: inputTextUsd + inputAudioUsd + outputTextUsd + outputAudioUsd,
  };
}
