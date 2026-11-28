/** Menüknopf „Speichern“ an einer Antwort: Als Word-Dokument, Als PDF, Drucken … */
import { type SessionState, sourcesForTurn } from '@bh/agent-core';
import { FileDoc, FilePdf, Printer } from '@phosphor-icons/react';
import { useRef } from 'react';
import { app } from '../../state/app';
import type { ConvItem } from '../../state/conversation';
import { printAnswer, type SaveDeps, type SaveFormat, saveAnswer, type SavePicker } from '../../state/features/save-answer';
import { ActionMenu } from '../ActionMenu';

type AssistantItem = Extract<ConvItem, { kind: 'assistant' }>;

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function save(format: SaveFormat, { text, turn, lastOfTurn }: AssistantItem) {
  const { session } = app.state;
  // Dieselben Quellen wie unter der Antwort (AssistantMessage)
  const fromTools =
    turn !== undefined && lastOfTurn ? sourcesForTurn({ turns: session.turns, messages: session.messages } as SessionState, turn) : [];
  const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  const deps: SaveDeps = {
    render: (arg) => app.feature.call('renderDocument', arg),
    toast: (message, tone) => app.toast(message, tone),
    picker: picker?.bind(window),
    download,
  };
  void saveAnswer(format, text, session.title, deps, fromTools);
}

export function SaveMenu({ item }: { item: AssistantItem }) {
  const root = useRef<HTMLSpanElement>(null);

  const print = () => {
    const answer = root.current?.closest<HTMLElement>('.msg-assistant');
    // Erst nach dem Schließen des Menüs drucken
    if (answer) setTimeout(() => printAnswer(answer, document.documentElement, window));
  };

  return (
    <span className="save-menu" ref={root}>
      <ActionMenu
        label="Speichern"
        items={[
          { label: 'Als Word-Dokument', icon: <FileDoc size={16} aria-hidden />, onSelect: () => save('docx', item) },
          { label: 'Als PDF', icon: <FilePdf size={16} aria-hidden />, onSelect: () => save('pdf', item) },
          { heading: 'Diagramme und Formeln als Text. Für das Abbild: Drucken und ‚Als PDF speichern‘ wählen.' },
          { label: 'Drucken …', icon: <Printer size={16} aria-hidden />, onSelect: print },
        ]}
      />
    </span>
  );
}
