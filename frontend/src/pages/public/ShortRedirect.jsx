import React, { useEffect, useState } from 'react'
import { useParams, useLocation, useNavigate } from 'react-router-dom'
import { Loader2, AlertCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import api from '../../lib/api'

export default function ShortRedirect({ kind }) {
    const { code } = useParams()
    const location = useLocation()
    const navigate = useNavigate()
    const { t } = useTranslation()
    const [notFound, setNotFound] = useState(false)

    useEffect(() => {
        let active = true
        const resolve = async () => {
            if (!kind || !code) {
                if (active) setNotFound(true)
                return
            }
            try {
                const res = await api.get(`/short/${kind}/${encodeURIComponent(code)}${location.search || ''}`)
                const target = res?.data?.target
                if (active && target && typeof target === 'string' && target.startsWith('/')) {
                    navigate(target, { replace: true })
                } else if (active) {
                    setNotFound(true)
                }
            } catch {
                if (active) setNotFound(true)
            }
        }
        resolve()
        return () => { active = false }
    }, [kind, code, location.search, navigate])

    if (notFound) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#F2F2F4] dark:bg-[#0C0C0E] p-4">
                <div className="w-full max-w-[360px] rounded-[22px] bg-white dark:bg-[#1C1C1E] border border-slate-200/90 dark:border-zinc-800 shadow-lg p-6 text-center">
                    <div className="w-11 h-11 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-3">
                        <AlertCircle className="w-5 h-5" />
                    </div>
                    <h1 className="text-[16px] font-bold text-slate-900 dark:text-white">
                        {t('common.link_not_found', 'Lien introuvable ou expiré')}
                    </h1>
                    <p className="text-[13px] text-slate-500 dark:text-zinc-400 mt-1.5">
                        {t('common.link_not_found_desc', 'Veuillez vérifier le lien ou contacter notre équipe.')}
                    </p>
                </div>
            </div>
        )
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-[#F2F2F4] dark:bg-[#0C0C0E]">
            <Loader2 className="w-7 h-7 animate-spin text-[color:var(--tenant-accent,#007EA7)]" />
        </div>
    )
}
