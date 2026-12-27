import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  POMODORO_PHASE_MAX_MINUTES,
  usePomodoroSessionStore,
} from '@/store/pomodoroSessionStore';
import { usePreferencesStore } from '@/store/preferencesStore';

const PRESETS = [
  { label: '25 / 5', focus: 25, short: 5, long: 15 },
  { label: '50 / 10', focus: 50, short: 10, long: 20 },
  { label: '15 / 3', focus: 15, short: 3, long: 10 },
] as const;

interface NumericSettingProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
}

function NumericSettingField({
  id,
  label,
  value,
  min,
  max,
  onCommit,
}: NumericSettingProps) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setDraft(String(clamped));
    onCommit(clamped);
  };

  return (
    <label htmlFor={id} className="space-y-1.5 text-xs">
      <span className="block font-medium text-foreground">{label}</span>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            e.currentTarget.blur();
          }
        }}
        className="h-8 font-mono text-xs tabular-nums"
      />
    </label>
  );
}

export function PomodoroSettingsSection() {
  const focusMinutes = usePreferencesStore((s) => s.focusMinutes);
  const shortBreakMinutes = usePreferencesStore((s) => s.shortBreakMinutes);
  const longBreakMinutes = usePreferencesStore((s) => s.longBreakMinutes);
  const cyclesBeforeLongBreak = usePreferencesStore(
    (s) => s.cyclesBeforeLongBreak,
  );
  const soundEnabled = usePreferencesStore((s) => s.soundEnabled);
  const autoStartNext = usePreferencesStore((s) => s.autoStartNext);

  const applyPreset = usePomodoroSessionStore((s) => s.applyPreset);
  const updateSettings = usePomodoroSessionStore((s) => s.updateSettings);

  return (
    <section
      aria-labelledby="settings-pomodoro-heading"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="settings-pomodoro-heading"
            className="text-sm font-semibold tracking-tight text-foreground"
          >
            Pomodoro y enfoque
          </h2>
          <p className="text-xs text-muted-foreground">
            Duraciones predeterminadas, ciclos y comportamiento del
            temporizador.
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          {PRESETS.map((preset) => {
            const active =
              focusMinutes === preset.focus &&
              shortBreakMinutes === preset.short;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  applyPreset(preset.focus, preset.short, preset.long)
                }
                className={cn(
                  'rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors',
                  active
                    ? 'border-accent-brand/50 bg-accent-brand/15 font-medium text-foreground'
                    : 'border-border bg-secondary/40 text-muted-foreground hover:text-foreground',
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <NumericSettingField
          id="settings-pomo-focus"
          label="Enfoque (min)"
          value={focusMinutes}
          min={1}
          max={POMODORO_PHASE_MAX_MINUTES.focus}
          onCommit={(v) => updateSettings({ focusMinutes: v })}
        />
        <NumericSettingField
          id="settings-pomo-short"
          label="Corto (min)"
          value={shortBreakMinutes}
          min={1}
          max={POMODORO_PHASE_MAX_MINUTES.short_break}
          onCommit={(v) => updateSettings({ shortBreakMinutes: v })}
        />
        <NumericSettingField
          id="settings-pomo-long"
          label="Largo (min)"
          value={longBreakMinutes}
          min={1}
          max={POMODORO_PHASE_MAX_MINUTES.long_break}
          onCommit={(v) => updateSettings({ longBreakMinutes: v })}
        />
        <NumericSettingField
          id="settings-pomo-cycles"
          label="Ciclos"
          value={cyclesBeforeLongBreak}
          min={2}
          max={8}
          onCommit={(v) => updateSettings({ cyclesBeforeLongBreak: v })}
        />
      </div>

      <div className="mt-4 divide-y divide-border/60 border-t border-border/60">
        <div className="flex items-center justify-between gap-3 py-3">
          <div>
            <label
              htmlFor="settings-pomo-autostart"
              className="block cursor-pointer text-xs font-medium text-foreground"
            >
              Iniciar siguiente fase automáticamente
            </label>
            <p
              id="settings-pomo-autostart-desc"
              className="text-[11px] text-muted-foreground"
            >
              Al terminar un bloque de enfoque o descanso, comienza el siguiente
              sin esperar clic.
            </p>
          </div>
          <input
            id="settings-pomo-autostart"
            type="checkbox"
            aria-describedby="settings-pomo-autostart-desc"
            checked={autoStartNext}
            onChange={(e) =>
              updateSettings({ autoStartNext: e.target.checked })
            }
            className="size-4 cursor-pointer accent-emerald-600"
          />
        </div>

        <div className="flex items-center justify-between gap-3 py-3 last:pb-0">
          <div>
            <label
              htmlFor="settings-pomo-sound"
              className="block cursor-pointer text-xs font-medium text-foreground"
            >
              Sonido suave al terminar
            </label>
            <p
              id="settings-pomo-sound-desc"
              className="text-[11px] text-muted-foreground"
            >
              Reproduce un aviso sintetizado offline al completar una fase.
            </p>
          </div>
          <input
            id="settings-pomo-sound"
            type="checkbox"
            aria-describedby="settings-pomo-sound-desc"
            checked={soundEnabled}
            onChange={(e) => updateSettings({ soundEnabled: e.target.checked })}
            className="size-4 cursor-pointer accent-emerald-600"
          />
        </div>
      </div>
    </section>
  );
}
