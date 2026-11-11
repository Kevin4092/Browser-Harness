import { PaperPlaneRight, Stop } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import { MODE_LABELS, type PermissionMode } from '@bh/agent-core';

export const SELECTABLE_MODES: PermissionMode[] = ['readonly', 'ask', 'auto'];

export function Composer({
  running,
  disabled,
  mode,
  onMode,
  models,
  modelId,
  onModel,
  onSend,
  onStop,
  placeholder,
}: {
  running: boolean;
  disabled?: boolean;
  mode: PermissionMode;
  onMode: (m: PermissionMode) => void;
  models: { id: string; label: string }[];
  modelId: string;
  onModel: (id: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  placeholder: string;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const send = () => {
    const t = text.trim();
    if (!t || running || disabled) return;
    onSend(t);
    setText('');
    if (ref.current) ref.current.style.height = '';
  };
  return (
    <div className="composer">
      <div className="composer-box">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label="Nachricht"
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {running ? (
          <button className="send" onClick={onStop} aria-label="Abbrechen" title="Abbrechen">
            <Stop size={18} weight="fill" />
          </button>
        ) : (
          <button className="send" onClick={send} disabled={!text.trim() || disabled} aria-label="Senden" title="Senden (Enter)">
            <PaperPlaneRight size={18} weight="fill" />
          </button>
        )}
      </div>
      <div className="composer-opts">
        <label className="sel">
          <span className="sr">Berechtigung</span>
          <select value={mode} onChange={(e) => onMode(e.target.value as PermissionMode)}>
            {SELECTABLE_MODES.map((m) => (
              <option key={m} value={m}>
                {MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </label>
        {models.length > 1 && (
          <label className="sel">
            <span className="sr">Modell</span>
            <select value={modelId} onChange={(e) => onModel(e.target.value)}>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
