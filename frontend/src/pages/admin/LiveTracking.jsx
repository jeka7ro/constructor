import React from 'react';
import MiniLiveTrackingMap from '../../components/MiniLiveTrackingMap';

export default function LiveTracking() {
    return (
        <div className="pb-0 md:pb-2 pt-0 bg-slate-50 dark:bg-slate-950">
            <div className="w-full h-[calc(100dvh-48px)] md:h-[calc(100vh-76px)] md:min-h-[640px] bg-white dark:bg-slate-900 rounded-none md:rounded-2xl border-0 md:border border-slate-200 dark:border-slate-800 shadow-none md:shadow-lg flex flex-col overflow-hidden">
                <MiniLiveTrackingMap />
            </div>
        </div>
    );
}
