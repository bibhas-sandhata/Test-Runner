import { useTranslation } from 'react-i18next';
import Select from '@/components/reusables/Select';
import { LANGUAGES } from '@/i18n';

/** Switches the interface language (i18next); the choice is remembered in localStorage. */
export default function LanguageSwitcher() {
  const { i18n, t } = useTranslation();
  const current = LANGUAGES.find((l) => i18n.language?.startsWith(l.code))?.code ?? 'en';
  return (
    <Select
      size="sm"
      className="w-32"
      aria-label={t('app.language')}
      value={current}
      onValueChange={(code) => void i18n.changeLanguage(code)}
      options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
    />
  );
}
