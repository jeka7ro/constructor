import { useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronUp, ChevronDown, ChevronsUpDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react'

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100]

/**
 * DataTable — macOS Tahoe style, reusable
 *
 * Props:
 *   columns: [{ key, label, sortable?, render?(row, rowIndex) }]
 *   data: array of row objects
 *   loading?: boolean
 *   defaultPageSize?: number
 *   emptyText?: string
 */
const EMPTY_ARRAY = []

export default function DataTable({
    columns = EMPTY_ARRAY,
    data = EMPTY_ARRAY,
    loading = false,
    defaultPageSize = 25,
    emptyText,
    searchable = false,
    searchPlaceholder,
    defaultSortKey = null,
    defaultSortDir = 'asc',
    rowStyle,
    rowClassName,
    onRowClick,
    mobileCard,
    pageSizeOptions,
    storageKey,
    tableClassName,
    compact = false,
    toolbarLeft = null
}) {
    const { t } = useTranslation()
    const [page, setPage] = useState(1)
    const [pageSize, setPageSize] = useState(defaultPageSize)
    const [sortKey, setSortKey] = useState(() => {
        if (storageKey) {
            const saved = localStorage.getItem(`${storageKey}_sortKey`)
            if (saved) return saved
        }
        return defaultSortKey
    })
    const [sortDir, setSortDir] = useState(() => {
        if (storageKey) {
            const saved = localStorage.getItem(`${storageKey}_sortDir`)
            if (saved) return saved
        }
        return defaultSortDir
    }) // 'asc' | 'desc'
    const [searchTerm, setSearchTerm] = useState('')

    // Deep search helper
    const matchesSearch = (obj, term) => {
        if (obj == null) return false;
        if (typeof obj === 'string' || typeof obj === 'number') {
            return String(obj).toLowerCase().includes(term);
        }
        if (Array.isArray(obj)) {
            return obj.some(item => matchesSearch(item, term));
        }
        if (typeof obj === 'object') {
            return Object.values(obj).some(val => matchesSearch(val, term));
        }
        return false;
    };

    // 1. Filter
    const filtered = useMemo(() => {
        if (!searchTerm) return data
        const lower = searchTerm.toLowerCase()
        return data.filter(row => matchesSearch(row, lower))
    }, [data, searchTerm])

    // 2. Sort
    const sorted = useMemo(() => {
        if (!sortKey) return filtered
        const col = columns.find(c => c.key === sortKey)
        return [...filtered].sort((a, b) => {
            const av = col?.sortValue ? col.sortValue(a) : (a[sortKey] ?? '')
            const bv = col?.sortValue ? col.sortValue(b) : (b[sortKey] ?? '')
            if (av === bv) return 0
            const cmp = av < bv ? -1 : 1
            return sortDir === 'asc' ? cmp : -cmp
        })
    }, [filtered, sortKey, sortDir, columns])

    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
    const safePage = Math.min(page, totalPages)
    const from = (safePage - 1) * pageSize
    const slice = sorted.slice(from, from + pageSize)

    const handleSort = (key) => {
        let newDir = 'asc'
        if (sortKey === key) {
            newDir = sortDir === 'asc' ? 'desc' : 'asc'
        }
        setSortKey(key)
        setSortDir(newDir)
        if (storageKey) {
            localStorage.setItem(`${storageKey}_sortKey`, key)
            localStorage.setItem(`${storageKey}_sortDir`, newDir)
        }
        setPage(1)
    }

    const handlePageSize = (e) => {
        setPageSize(Number(e.target.value))
        setPage(1)
    }

    const SortIcon = ({ col }) => {
        if (!col.sortable) return null
        if (sortKey !== col.key) return <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400 ml-1" />
        return sortDir === 'asc'
            ? <ChevronUp className="w-3.5 h-3.5 text-blue-500 ml-1" />
            : <ChevronDown className="w-3.5 h-3.5 text-blue-500 ml-1" />
    }

    return (
        <div className="flex flex-col min-h-0">
            {/* Toolbar (Optional left filters + Search on single row) */}
            {(searchable || toolbarLeft) && (
                <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap md:flex-nowrap items-center justify-between gap-3">
                    {toolbarLeft && <div className="min-w-0 flex items-center">{toolbarLeft}</div>}
                    {searchable && (
                    <div className="relative w-full md:w-80 shrink-0">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <input
                            type="text"
                            placeholder={searchPlaceholder || t('common.search', 'Caută...')}
                            value={searchTerm}
                            onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
                            className="w-full h-[40px] pl-9 pr-9 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-full text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-shadow"
                        />
                        {searchTerm && (
                            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1 bg-blue-600 px-2 py-1 rounded-full shadow-sm">
                                <span className="text-[10px] font-bold text-white">
                                    {filtered.length}/{data.length}
                                </span>
                                <button
                                    onClick={() => { setSearchTerm(''); setPage(1); }}
                                    className="p-0.5 hover:bg-blue-700 rounded-full transition-colors ml-0.5 text-white"
                                    title={t('common.clear')}
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            </div>
                        )}
                    </div>
                    )}
                </div>
            )}

            {/* Mobile Card View */}
            {mobileCard && (
                <div className="md:hidden flex flex-col bg-slate-50/50 dark:bg-slate-900/50 border-t border-slate-200/80 dark:border-slate-800 py-1">
                    {loading ? (
                        <div className="py-10 text-center text-sm text-slate-400">{t('common.loading')}</div>
                    ) : slice.length === 0 ? (
                        <div className="py-10 text-center text-sm text-slate-400">{emptyText || t('common.no_data')}</div>
                    ) : (
                        slice.map((row, idx) => (
                            <div key={row.id ?? idx} className={onRowClick ? 'cursor-pointer active:bg-slate-50 dark:active:bg-slate-800' : ''} onClick={onRowClick ? (e) => {
                                if (e.target.closest('button,a,input,select,textarea')) return;
                                onRowClick(row, sorted);
                            } : undefined}>
                                {mobileCard(row, from + idx)}
                            </div>
                        ))
                    )}
                </div>
            )}

            {/* Table */}
            <div className={`overflow-x-auto pb-1 ${mobileCard ? 'hidden md:block' : ''}`}>
                <table className={`w-full text-[14px] text-left tabular-nums ${tableClassName || ''}`}>
                    <thead className="tahoe-table-header bg-slate-50/90 dark:bg-slate-900/85 text-slate-600 dark:text-slate-300 border-b border-slate-200/90 dark:border-slate-700 text-[13px] font-bold">
                        <tr>
                            {/* Row number column */}
                            <th className={`${compact ? 'px-2 py-2.5 w-10' : 'px-3.5 py-3 w-12'} text-center select-none text-slate-500 dark:text-slate-400 font-bold`}>
                                №
                            </th>
                            {columns.map(col => (
                                <th
                                    key={col.key || col.label}
                                    className={[
                                        compact ? 'px-2.5 py-2.5' : 'px-4 py-3',
                                        'whitespace-nowrap select-none font-bold',
                                        col.align === 'right' ? 'text-right' : 'text-left',
                                        col.sortable ? 'cursor-pointer hover:text-slate-950 dark:hover:text-white transition-colors' : '',
                                        col.className || ''
                                    ].filter(Boolean).join(' ')}
                                    onClick={col.sortable ? () => handleSort(col.key) : undefined}
                                >
                                    <span className={`inline-flex items-center ${col.align === 'right' ? 'justify-end w-full' : ''}`}>
                                        {col.label}
                                        <SortIcon col={col} />
                                    </span>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 bg-white dark:bg-slate-900">
                        {loading ? (
                            <tr>
                                <td colSpan={columns.length + 1} className="px-4 py-10 text-center text-[14px] text-slate-400">
                                    {t('common.loading')}
                                </td>
                            </tr>
                        ) : slice.length === 0 ? (
                            <tr>
                                <td colSpan={columns.length + 1} className="px-4 py-10 text-center text-[14px] text-slate-400">
                                    {emptyText || t('common.no_data')}
                                </td>
                            </tr>
                        ) : (
                            slice.map((row, idx) => (
                                <tr
                                    key={row.id ?? idx}
                                    className={`tahoe-table-row hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors group ${onRowClick ? 'cursor-pointer' : ''} ${rowClassName ? rowClassName(row) : ''}`}
                                    style={rowStyle ? rowStyle(row) : undefined}
                                    onClick={onRowClick ? (e) => {
                                        // Nu naviga daca s-a dat click pe un buton/link/input din rand
                                        if (e.target.closest('button,a,input,select,textarea')) return
                                        onRowClick(row, sorted)
                                    } : undefined}
                                >
                                    <td className={`${compact ? 'px-2 py-2.5 text-[13px]' : 'px-3.5 py-3 text-[13.5px]'} text-center text-slate-500 dark:text-slate-400 font-bold tabular-nums`}>
                                        {from + idx + 1}
                                    </td>
                                    {columns.map(col => (
                                        <td key={col.key || col.label} className={`${compact ? 'px-2.5 py-2.5' : 'px-4 py-3'} align-middle text-slate-900 dark:text-white ${col.align === 'right' ? 'text-right' : ''} ${col.className || ''}`}>
                                            {col.render ? col.render(row, from + idx) : (row[col.key] ?? '—')}
                                        </td>
                                    ))}
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Pagination Footer */}
            <div className="px-5 py-3 border-t border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20 flex flex-col sm:flex-row justify-between items-center gap-3 text-[13px] font-semibold text-slate-600 dark:text-slate-400">
                <div className="flex items-center gap-2">
                    <span className="uppercase tracking-wide">{t('datatable.show', 'Afișează')}</span>
                    <select
                        value={pageSize}
                        onChange={handlePageSize}
                        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-full px-3 py-1 font-semibold focus:ring-2 focus:ring-blue-500 outline-none"
                    >
                        {(pageSizeOptions || [10, 15, 25, 50, 99999]).map(s => (
                            <option key={s} value={s}>{s === 99999 ? t('datatable.all', 'Toate') : s}</option>
                        ))}
                    </select>
                </div>
                <div className="flex items-center gap-4">
                    <span className="font-bold text-slate-700 dark:text-slate-300">{t('datatable.total', 'Total:')} {data.length}</span>
                    <span className="w-px h-4 bg-slate-300 dark:bg-slate-600"></span>
                    <span>{t('datatable.page', 'Pagina')} {safePage} {t('datatable.of', 'din')} {totalPages || 1}</span>
                    <div className="flex gap-1">
                        <button
                            onClick={() => setPage(p => Math.max(1, p - 1))}
                            disabled={safePage <= 1}
                            className="p-1.5 rounded-full hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 transition-colors"
                        >
                            <ChevronLeft className="w-4 h-4" />
                        </button>
                        <button
                            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                            disabled={safePage >= totalPages || totalPages === 0}
                            className="p-1.5 rounded-full hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-30 transition-colors"
                        >
                            <ChevronRight className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}
