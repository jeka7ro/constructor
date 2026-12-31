import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import ro from './ro.json'
import en from './en.json'
import de from './de.json'
import fr from './fr.json'
import nl from './nl.json'

const VALID_LANGS = new Set(['ro', 'en', 'de', 'fr', 'nl'])
export const USER_LANG_KEY = 'user_ui_language'

export function getSavedUserLanguage() {
    try {
        const explicit = (localStorage.getItem(USER_LANG_KEY) || '').slice(0, 2).toLowerCase()
        if (VALID_LANGS.has(explicit)) return explicit
    } catch {}
    return ''
}

export function getBrowserPreferredLanguage() {
    try {
        const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0
            ? navigator.languages
            : [navigator.language || '']
        for (const l of langs) {
            const base = String(l || '').slice(0, 2).toLowerCase()
            if (VALID_LANGS.has(base)) return base
        }
    } catch {}
    return ''
}

export function setPersistentUserLanguage(code) {
    const clean = String(code || '').slice(0, 2).toLowerCase()
    if (!VALID_LANGS.has(clean)) return
    try {
        localStorage.setItem(USER_LANG_KEY, clean)
        localStorage.setItem('language', clean)
    } catch {}
    i18n.changeLanguage(clean)
}

i18n
    .use(initReactI18next)
    .init({
        resources: {
            ro: { translation: ro },
            en: { translation: en },
            de: { translation: de },
            fr: { translation: fr },
            nl: { translation: nl }
        },
        lng: getSavedUserLanguage() || getBrowserPreferredLanguage() || 'fr',
        fallbackLng: 'fr',
        interpolation: { escapeValue: false },
    })

export default i18n
