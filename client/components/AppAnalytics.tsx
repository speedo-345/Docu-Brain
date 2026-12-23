'use client';

import { Analytics } from '@vercel/analytics/next';
import { usePathname } from 'next/navigation';

export default function AppAnalytics() {
  const pathname = usePathname();
  if (pathname === '/shared') return null;

  return <Analytics beforeSend={event =>
    window.location.pathname === '/shared' ? null : event
  } />;
}
