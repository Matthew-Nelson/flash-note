'use client';

import { DraftContext } from '@/hooks/use-draft-guard';
import { createContext, useContext, useState } from 'react';
import { Sidebar } from './Sidebar';

const SidebarContext = createContext<{ openSidebar: () => void }>({
  openSidebar: () => {},
});

export function useSidebar() {
  return useContext(SidebarContext);
}

interface DashboardShellProps {
  user: { email: string };
  children: React.ReactNode;
}

export function DashboardShell({ user, children }: DashboardShellProps) {
  const [drafts] = useState(() => new Set<symbol>());
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <SidebarContext.Provider value={{ openSidebar: () => setSidebarOpen(true) }}>
      <DraftContext.Provider value={drafts}>
        <div className="flex min-h-screen">
          <Sidebar
            user={user}
            isOpen={sidebarOpen}
            onClose={() => setSidebarOpen(false)}
          />
          <div className="flex-1 flex flex-col min-w-0">
            {children}
          </div>
        </div>
      </DraftContext.Provider>
    </SidebarContext.Provider>
  );
}
