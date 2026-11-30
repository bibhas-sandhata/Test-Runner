import { useEffect } from 'react';
import * as topLoader from '@/lib/topLoader';

/** Suspense fallback: runs the top progress bar while a lazy page loads, renders nothing. */
export default function TopLoaderFallback() {
  useEffect(() => {
    topLoader.start();
    return () => topLoader.done();
  }, []);
  return null;
}
