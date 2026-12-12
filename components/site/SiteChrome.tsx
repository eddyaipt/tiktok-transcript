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
          <AccountArea layout="list" className="nav-account" />
        </nav>
        <AccountArea className="header-account" />
        <button type="button" className="menu" aria-expanded={open} aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "Menu"}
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
