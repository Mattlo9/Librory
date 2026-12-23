import { AppearanceSettingsSection } from '@/features/settings/components/AppearanceSettingsSection';
import { BackupRestoreSection } from '@/features/settings/components/BackupRestoreSection';
import { PomodoroSettingsSection } from '@/features/settings/components/PomodoroSettingsSection';
import { ShortcutsAndAboutSection } from '@/features/settings/components/ShortcutsAndAboutSection';
import { StorageDiagnosticsSection } from '@/features/settings/components/StorageDiagnosticsSection';

export function SettingsView() {
  return (
    <div className="mx-auto max-w-4xl space-y-5 px-6 py-7">
      <div className="space-y-1">
        <h2 className="font-sans text-lg font-semibold tracking-tight text-foreground">
          Ajustes
        </h2>
        <p className="text-xs text-muted-foreground">
          Respaldos portátiles, diagnóstico local y preferencias de tu
          biblioteca.
        </p>
      </div>

      <BackupRestoreSection />
      <StorageDiagnosticsSection />
      <AppearanceSettingsSection />
      <PomodoroSettingsSection />
      <ShortcutsAndAboutSection />
    </div>
  );
}
