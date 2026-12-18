import { useCallback, useEffect, useState } from 'react';
import { AdminPanel } from './components/AdminPanel';
import { DispatchForm } from './components/DispatchForm';
import type { PublicAppConfig } from './types/dispatch';

const DEFAULT_PUBLIC_CONFIG: PublicAppConfig = {
  companyName: 'Shreeji Imaging & Diagnostics Centre Pvt. Ltd.',
  appTitle: 'SHREEJI DRIVER DISPATCH',
  defaultUnit: 'mCi',
  timezone: 'Asia/Kolkata',
  dateFormat: 'DD-MM-YYYY',
  webhookEnv: 'test',
};

function checkIsAdminRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('admin') === '1';
}

export default function App() {
  const [isAdmin, setIsAdmin] = useState<boolean>(() => checkIsAdminRoute());
  const [publicConfig, setPublicConfig] = useState<PublicAppConfig>(DEFAULT_PUBLIC_CONFIG);

  const loadPublicConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/config/public');
      if (res.ok) {
        const cfg = (await res.json()) as PublicAppConfig;
        setPublicConfig(cfg);
        document.title = cfg.appTitle || 'SHREEJI DRIVER DISPATCH';
      }
    } catch {
      // Keep safe defaults
    }
  }, []);

  useEffect(() => {
    void loadPublicConfig();
  }, [loadPublicConfig]);

  useEffect(() => {
    const onPopState = () => {
      setIsAdmin(checkIsAdminRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const exitAdmin = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('admin');
    window.history.pushState({}, '', url.pathname + url.search);
    setIsAdmin(false);
  };

  if (isAdmin) {
    return (
      <AdminPanel
        onExitAdmin={exitAdmin}
        onConfigUpdated={() => void loadPublicConfig()}
      />
    );
  }

  return <DispatchForm publicConfig={publicConfig} />;
}
