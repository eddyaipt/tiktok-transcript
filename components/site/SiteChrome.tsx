"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import type { SiteConfig } from "@/lib/site-config";
import { AccountArea } from "@/components/AccountArea";

type ChromeProps = { config: SiteConfig; currentPath?: string };

function pathOf(href: string) {
  return href.endsWith("/") ? href : `${href}/`;
}

export function SiteHeader({ config, currentPath }: ChromeProps) {
  const [open, setOpen] = useState(false);
  const pathname = currentPath || usePathname() || "/";
  const here = pathname.endsWith("/") ? pathname : `${pathname}/`;
  const nav = config.nav ?? [];
  return (
    <header className="site-header">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="bar">
        <a className="brand" href="/">
          {config.brandLogo ? <img className="brand-logo" src={config.brandLogo} alt="" /> : null}
          {config.brandName}
        </a>
        <nav className={open ? "nav open" : "nav"} aria-label="Pages">
          {nav.map((item) => (
            <a key={item.href} href={item.href} aria-current={pathOf(item.href) === here || (item.href === "/" && here === "/") ? "page" : undefined}>
              {item.label}
            </a>
          ))}
          <div className="nav-account">
            <AccountArea layout="list" />
          </div>
        </nav>
        <div className="bar-account">
          <AccountArea />
        </div>
        <button type="button" className="menu" aria-expanded={open} aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
            {open ? <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" /> : <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" />}
          </svg>
        </button>
      </div>
    </header>
  );
}

export function SiteFooter({ config }: { config: SiteConfig }) {
  const groups = config.footerGroups ?? [];
  return (
    <footer className="foot">
      <div className="foot-inner">
      <div className="foot-grid">
        {groups.map((group) => (
          <div key={group.title}>
            <strong>{group.title}</strong>
            <div>
              {group.links.map((link) => (
                <a key={link.href} href={link.href}>
                  {link.label}
                </a>
              ))}
            </div>
          </div>
        ))}
      </div>
      {config.footerNote ? <p>{config.footerNote}</p> : null}
      </div>
    </footer>
  );
}
