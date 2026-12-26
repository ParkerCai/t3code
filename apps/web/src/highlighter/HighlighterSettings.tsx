import { SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { usePreferences, updateHighlighter, type Preferences } from "./preferences";
import { HighlightPreview } from "./preview";
import { themeFor } from "./rules";
import { useGT } from "gt-react";

function Choice<T extends string>({
  choices,
  value,
  set,
  label,
}: {
  choices: Record<T, string>;
  value: T;
  set: (value: T) => void;
  label: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (v && Object.hasOwn(choices, v)) set(v as T);
      }}
    >
      <SelectTrigger size="sm" className="min-w-40" aria-label={label}>
        <SelectValue>{choices[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {(Object.keys(choices) as T[]).map((key) => (
          <SelectItem key={key} value={key}>
            {choices[key]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function HighlighterSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const modes = {
    auto: gt`Match conversation`,
    codex: gt`Always Codex`,
    claude: gt`Always Claude`,
    off: gt`Off`,
  };
  const palettes = {
    auto: gt`Auto (Codex light, Claude by theme)`,
    light: gt`Light`,
    dark: gt`Dark`,
  };
  const prefs = usePreferences();
  const enabled = prefs.mode !== "off";
  return (
    <>
      <SettingsRow
        devicePreference
        {...setting("reply-highlights")}
        description={
          prefs.mode === "auto" || !enabled
            ? gt`Send each finished reply and its prompt to the same provider using the default Codex or Claude login. Uses subscription quota.`
            : gt`Send prompts and replies from all local providers to ${prefs.mode === "claude" ? "Claude" : "Codex"} using its default login. Uses subscription quota.`
        }
        control={
          <Choice<Preferences["mode"]>
            choices={modes}
            value={prefs.mode}
            label={gt`Highlighter provider`}
            set={(mode) => updateHighlighter({ mode })}
          />
        }
      />
      {enabled && (
        <>
          <SettingsRow
            devicePreference
            title={gt`Highlight colors`}
            description={<HighlightPreview theme={themeFor(prefs)} />}
            control={
              <Choice<Preferences["theme"]>
                choices={palettes}
                value={prefs.theme}
                label={gt`Highlight colors`}
                set={(theme) => updateHighlighter({ theme })}
              />
            }
          />
          <SettingsRow
            devicePreference
            title={gt`Color swatches`}
            description={gt`Preview hex and RGB colors locally as the reply streams.`}
            control={
              <Switch
                aria-label={gt`Color swatches`}
                checked={prefs.swatches}
                onCheckedChange={(swatches) => updateHighlighter({ swatches })}
              />
            }
          />
          <SettingsRow
            devicePreference
            title={gt`Recent replies`}
            description={gt`Type /highlight to check this many recent replies or /highlight 10 to specify a count.`}
            control={
              <Input
                size="sm"
                type="number"
                min={1}
                max={20}
                aria-label={gt`Recent replies`}
                className="w-16"
                key={prefs.recent}
                defaultValue={prefs.recent}
                onBlur={(e) => {
                  const recent = e.target.valueAsNumber;
                  if (Number.isInteger(recent) && recent >= 1 && recent <= 20)
                    updateHighlighter({ recent });
                  else e.target.value = String(prefs.recent);
                }}
              />
            }
          />
          {(["codex", "claude"] as const)
            .filter((provider) => prefs.mode === "auto" || prefs.mode === provider)
            .map((provider) => {
              const label =
                provider === "claude" ? gt`Claude highlight model` : gt`Codex highlight model`;
              return (
                <SettingsRow
                  key={provider}
                  devicePreference
                  title={label}
                  description={gt`Leave blank to use the default.`}
                  control={
                    <Input
                      size="sm"
                      font="mono"
                      aria-label={label}
                      className="w-44"
                      maxLength={96}
                      placeholder={provider === "claude" ? "claude-haiku-5-5" : "gpt-6-luna"}
                      defaultValue={prefs[provider]}
                      onBlur={(e) => {
                        const name = e.target.value.trim();
                        if (!name || /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(name))
                          updateHighlighter({ [provider]: name });
                        else e.target.value = prefs[provider];
                      }}
                    />
                  }
                />
              );
            })}
        </>
      )}
    </>
  );
}
