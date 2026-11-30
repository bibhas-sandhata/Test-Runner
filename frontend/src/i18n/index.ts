import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import en from './locales/en.json';
import ar from './locales/ar.json';
import hi from './locales/hi.json';

// App UI localization (the interface's own strings). Generated test content is translated
// separately by the backend's machine translation -- i18next only serves these fixed strings.

export const LANGUAGES = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'ar', label: 'العربية', dir: 'rtl' },
  { code: 'hi', label: 'हिन्दी', dir: 'ltr' },
] as const;

function applyDocumentLanguage(lng: string) {
  const lang = LANGUAGES.find((l) => lng.startsWith(l.code)) ?? LANGUAGES[0];
  document.documentElement.lang = lang.code;
  document.documentElement.dir = lang.dir;
}

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en }, ar: { translation: ar }, hi: { translation: hi } },
    fallbackLng: 'en',
    supportedLngs: LANGUAGES.map((l) => l.code),
    nonExplicitSupportedLngs: true,
    interpolation: { escapeValue: false }, // React already escapes
    detection: { order: ['localStorage', 'navigator'], caches: ['localStorage'], lookupLocalStorage: 'po_lang' },
    returnNull: false,
  });

applyDocumentLanguage(i18n.language || 'en');
i18n.on('languageChanged', applyDocumentLanguage);

export default i18n;
