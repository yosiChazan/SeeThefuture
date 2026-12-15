import { Anchor, type AnchorProps } from '@mantine/core';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { isCurrentOwnership } from '../lib/format';
import type { Country, Ownership } from '../lib/types';

// Names that are links wherever the office sees them (SPEC decision 285): a client or a contact
// opens their card, a city or a project opens the properties list filtered to it, and an
// apartment opens its card (PropertyAnchor). The addresses are built here only, so a new page
// (a project card) changes one line.

const stop = (e: React.MouseEvent) => e.stopPropagation();   // a link inside a clickable row opens the link only

export function partyHref(id: string, contact = false): string {
  return `${contact ? '/contacts' : '/clients'}/${id}`;
}

export function cityHref(city: string, country?: Country | null): string {
  const q = new URLSearchParams();
  if (country) q.set('country', country);
  q.set('city', city);
  return `/properties?${q}`;
}

// With its id a project opens its card (decision 284); without, the properties list filtered to it.
export function projectHref(project: string, city?: string | null, country?: Country | null, id?: string | null): string {
  if (id) return `/projects/${id}`;
  const q = new URLSearchParams();
  if (country) q.set('country', country);
  if (city) q.set('city', city);
  q.set('project', project);
  return `/properties?${q}`;
}

type Base = Omit<AnchorProps, 'children'> & { children?: ReactNode };

// A person or a company. `contact` opens it under the contacts tab; the card is the same.
export function PartyLink({ party, contact, children, ...rest }: Base & { party: { id: string; display_name: string } | null | undefined; contact?: boolean }) {
  if (!party) return <>{children ?? '—'}</>;
  return <Anchor component={Link} to={partyHref(party.id, contact)} size="sm" onClick={stop} {...rest}>{children ?? party.display_name}</Anchor>;
}

// Several parties, separated by commas (an apartment's owners).
export function PartyLinks({ parties, contact, empty = '—', ...rest }: Base & { parties: { id: string; display_name: string }[]; contact?: boolean; empty?: ReactNode }) {
  if (!parties.length) return <>{empty}</>;
  return <>{parties.map((p, i) => <Fragment key={p.id}>{i > 0 && ', '}<PartyLink party={p} contact={contact} {...rest} /></Fragment>)}</>;
}

export function OwnerLinks({ ownerships, ...rest }: Base & { ownerships: Ownership[]; empty?: ReactNode }) {
  return <PartyLinks parties={ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party)} {...rest} />;
}

export function CityLink({ city, country, children, ...rest }: Base & { city: string | null | undefined; country?: Country | null }) {
  if (!city) return <>{children ?? '—'}</>;
  return <Anchor component={Link} to={cityHref(city, country)} size="sm" onClick={stop} {...rest}>{children ?? city}</Anchor>;
}

export function ProjectLink({ id, project, city, country, children, ...rest }: Base & { id?: string | null; project: string | null | undefined; city?: string | null; country?: Country | null }) {
  if (!project) return <>{children ?? '—'}</>;
  return <Anchor component={Link} to={projectHref(project, city, country, id)} size="sm" onClick={stop} dir="auto" {...rest}>{children ?? project}</Anchor>;
}
