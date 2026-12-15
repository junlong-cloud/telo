import type { ApeMotionState } from './ape-motion';

export interface ChannelApeStateInput {
  isStreaming: boolean;
  hasPendingClarity: boolean;
  hasPendingApproval: boolean;
  hasRunningToolOrDelegate: boolean;
  hasStreamingContent: boolean;
  hasStreamError: boolean;
  justCompleted: boolean;
  isComposing: boolean;
}

export function deriveChannelApeState(input: ChannelApeStateInput): ApeMotionState {
  if (input.isStreaming) {
    if (input.hasPendingApproval || input.hasPendingClarity) return 'listening';
    if (input.hasRunningToolOrDelegate) return 'working';
    if (input.hasStreamingContent) return 'speaking';
    return 'thinking';
  }
  if (input.hasStreamError) return 'error';
  if (input.justCompleted) return 'success';
  if (input.isComposing) return 'listening';
  return 'idle';
}

export interface AuthApeStateInput {
  submitting: boolean;
  hasError: boolean;
  passwordFocused: boolean;
}

export function deriveAuthApeState(input: AuthApeStateInput): ApeMotionState {
  if (input.submitting) return 'thinking';
  if (input.hasError) return 'error';
  if (input.passwordFocused) return 'sleeping';
  return 'idle';
}
