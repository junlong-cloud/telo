import React from 'react';
import { ArrowUp, CornerDownRight, Paperclip, Undo2 } from 'lucide-react';
import type { ToolEventDTO } from '@teachcub/shared';
import { AttachmentTray } from './AttachmentTray';
import { parseMessageAttachments, type ChatAttachmentItem } from '../utils/attachments';

export const USER_STEER_TOOL_NAME = '__user_steer__';

export interface QueuedPromptItem {
  id: string;
  text: string;
  attachments: ChatAttachmentItem[];
  replyTo?: {
    id: string;
    senderName: string;
    excerpt: string;
  } | null;
  createdAt: number;
}

export function isSteerToolEvent(ev: Pick<ToolEventDTO, 'toolName'>): boolean {
  return ev.toolName === USER_STEER_TOOL_NAME;
}

interface PromptQueueBarProps {
  items: QueuedPromptItem[];
  isStreaming: boolean;
  steeringId?: string | null;
  onSteer: (item: QueuedPromptItem) => void;
  onWithdraw: (item: QueuedPromptItem) => void;
  onSendNow?: (item: QueuedPromptItem) => void;
}

export const PromptQueueBar: React.FC<PromptQueueBarProps> = ({
  items,
  isStreaming,
  steeringId,
  onSteer,
  onWithdraw,
  onSendNow
}) => {
  if (items.length === 0) return null;

  return (
    <div className="telo-queue-stack" aria-label="排队中的提示词">
      {items.map((item) => {
        const preview = item.text.replace(/\s+/g, ' ').trim();
        const isBusy = steeringId === item.id;
        return (
          <div key={item.id} className="telo-queue-card">
            <div className="telo-queue-main">
              <span className={`telo-queue-status ${isStreaming ? '' : 'paused'}`}>
                <span className="telo-queue-dot" />
                {isStreaming ? '排队中' : '待发送'}
              </span>
              {preview && (
                <span className="telo-queue-text" title={item.text}>
                  {preview}
                </span>
              )}
              {item.attachments.length > 0 && (
                <span className="telo-queue-att-pill" title={item.attachments.map((a) => a.name).join('、')}>
                  <Paperclip size={11} />
                  <span>
                    {item.attachments.length === 1
                      ? item.attachments[0]!.name
                      : `${item.attachments.length} 个附件`}
                  </span>
                </span>
              )}
            </div>

            <div className="telo-queue-actions">
              {isStreaming ? (
                <button
                  type="button"
                  className="telo-queue-btn steer"
                  disabled={isBusy}
                  title="立即并入当前执行轮次，按这条指令继续推进"
                  onClick={() => onSteer(item)}
                >
                  <CornerDownRight size={13} />
                  <span>{isBusy ? '引导中…' : '引导'}</span>
                </button>
              ) : onSendNow ? (
                <button
                  type="button"
                  className="telo-queue-btn steer"
                  title="立即发送这条消息"
                  onClick={() => onSendNow(item)}
                >
                  <ArrowUp size={13} />
                  <span>发送</span>
                </button>
              ) : null}
              <button
                type="button"
                className="telo-queue-btn withdraw"
                disabled={isBusy}
                title="撤回至输入框重新编辑"
                onClick={() => onWithdraw(item)}
              >
                <Undo2 size={13} />
                <span>撤回</span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface SteeredPromptCardProps {
  content: string;
  showConnector?: boolean;
  onClickFile?: (item: ChatAttachmentItem) => void;
  onClickImage?: (item: ChatAttachmentItem) => void;
}

export const SteeredPromptCard: React.FC<SteeredPromptCardProps> = ({
  content,
  showConnector = true,
  onClickFile,
  onClickImage
}) => {
  const parsed = parseMessageAttachments(content);
  return (
    <div className={`telo-steered-card-wrap ${showConnector ? '' : 'no-connector'}`}>
      {showConnector && <span className="telo-steered-connector" aria-hidden="true" />}
      <div className="telo-steered-card">
        <div className="telo-steered-head">
          <CornerDownRight size={12} />
          <span>已引导</span>
        </div>
        {parsed.text.trim() && <div className="telo-steered-text">{parsed.text}</div>}
        {parsed.attachments.length > 0 && (
          <div className="telo-steered-atts">
            <AttachmentTray
              attachments={parsed.attachments}
              compact
              onClickFile={onClickFile}
              onClickImage={onClickImage}
            />
          </div>
        )}
      </div>
    </div>
  );
};
