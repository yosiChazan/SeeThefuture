import { Alert, Center, Loader, Stack } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { finishGmailConnect } from '../lib/gmail';

// Google sends the admin back here with ?code=… after they allow reading the mailbox (decision 279).
export function GmailCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(params.get('error'));
  const once = useRef(false);
  useEffect(() => {
    const code = params.get('code');
    if (!code || once.current) return;
    once.current = true;
    finishGmailConnect(code, params.get('state'))
      .then((r) => { notifications.show({ color: 'teal', message: `Gmail מחובר: ${r.email}` }); navigate('/settings?tab=connections', { replace: true }); })
      .catch((e: Error) => setError(e.message));
  }, [params, navigate]);
  if (error) return <Stack><Alert color="red" title="החיבור ל-Gmail לא הצליח">{error}</Alert><Link to="/settings?tab=connections">חזרה להגדרות</Link></Stack>;
  return <Center p="xl"><Loader /></Center>;
}
