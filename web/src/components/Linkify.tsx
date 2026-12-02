import { Anchor } from '@mantine/core';
import { Fragment } from 'react';
import { splitLinks } from '../lib/links';

// Web addresses in a message's text (decision 232): in another colour, opening in a new tab.
// The addresses are found as in a task's text (decision 92); only http(s) addresses are links.
export function Linkify({ text }: { text: string }) {
  return <>{splitLinks(text).map((p, i) => 'url' in p && /^https?:\/\//i.test(p.url)
    ? <Anchor key={i} href={p.url} target="_blank" rel="noopener noreferrer" c="blue.7" underline="always" onClick={(e) => e.stopPropagation()} style={{ overflowWrap: 'anywhere' }}>{p.label ?? p.url}</Anchor>
    : <Fragment key={i}>{'url' in p ? (p.label ?? p.url) : p.text}</Fragment>)}</>;
}
