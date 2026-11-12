import {
  Briefcase,
  Calculator,
  ChatsCircle,
  ClipboardText,
  Envelope,
  GraduationCap,
  type Icon,
  Lightbulb,
  Megaphone,
  PenNib,
  Robot,
  Scales,
  ShieldCheck,
  Translate,
  Truck,
  Wrench,
} from '@phosphor-icons/react';

/** Kleine, sachliche Auswahl für Assistenten */
export const ASSISTANT_ICONS: Record<string, Icon> = {
  Robot,
  Scales,
  Calculator,
  Briefcase,
  ChatsCircle,
  ClipboardText,
  Envelope,
  GraduationCap,
  Lightbulb,
  Megaphone,
  PenNib,
  ShieldCheck,
  Translate,
  Truck,
  Wrench,
};

export function AssistantIcon({ name, size = 20, weight = 'bold' }: { name?: string; size?: number; weight?: 'bold' | 'duotone' }) {
  const I = (name && ASSISTANT_ICONS[name]) || null;
  if (I) return <I size={size} weight={weight} aria-hidden />;
  if (name && [...name].length === 1) return <span className="assistant-glyph" aria-hidden style={{ fontSize: size * 0.8 }}>{name}</span>;
  return <Robot size={size} weight={weight} aria-hidden />;
}
