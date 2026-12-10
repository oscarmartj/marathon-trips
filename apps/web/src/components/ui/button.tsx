import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { isExternalHref } from '@/lib/content';
import { lp } from '@/lib/i18n';

export type ButtonVariant = 'lime' | 'dark' | 'outline-light' | 'outline-dark';

interface Common {
  /**
   * `lime`: the main action on a dark or coloured block (its colour follows `--tone`, so a race accent can tint it).
   * `dark`: the main action on a light block. `outline-light`: a second action on a dark block. `outline-dark`: a second
   * action on a light block.
   */
  variant?: ButtonVariant;
  size?: 'md' | 'lg';
  children: ReactNode;
  className?: string;
}

type LinkProps = Common & { href: string } & { onClick?: never; type?: never };
type ActionProps = Common & { href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>;

/** Class names for a pill, for the rare place that must style something else (a submit input wrapper) the same way. */
export const pillClass = (variant: ButtonVariant = 'lime', size: 'md' | 'lg' = 'md', extra?: string) =>
  ['pill', `pill--${variant}`, size === 'lg' ? 'pill--lg' : '', extra ?? ''].filter(Boolean).join(' ');

/**
 * The pill button of the redesigned site (task 17.1). With `href` it is a link (`/races` is put in the request's language,
 * an outside address opens as an ordinary link); without, a `<button type="button">` unless `type` says otherwise. Server
 * component: no client JavaScript. Keep the label short and say what happens; where several buttons share a label (one per
 * race), put the name in the children as visually hidden text.
 */
export function Button(props: LinkProps | ActionProps) {
  const { variant = 'lime', size = 'md', className, children } = props;
  const cls = pillClass(variant, size, className);
  if (props.href !== undefined) {
    return isExternalHref(props.href) ? (
      <a className={cls} href={props.href} rel="noopener noreferrer">{children}</a>
    ) : (
      <Link className={cls} href={props.href.startsWith('#') ? props.href : lp(props.href)}>{children}</Link>
    );
  }
  const { variant: _v, size: _s, className: _c, children: _ch, href: _h, ...rest } = props;
  return <button type="button" {...rest} className={cls}>{children}</button>;
}
