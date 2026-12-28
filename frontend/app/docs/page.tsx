import type { Metadata } from "next";
import Link from "next/link";
import { DocsPage, H2 } from "../../components/docs/DocsPage";
import { Icon } from "../../components/Icon";
import { Callout } from "../../components/ui";
import { CONFIRMATION_SECONDS, COVERAGE, MAINTENANCE, TOKENS } from "../../lib/config";
import { formatLongDate, groupInteger } from "../../lib/format";

export const metadata: Metadata = { title: "Documentation" };

const SECTIONS = [
  { href: "/docs/guide/", title: "Product guide", text: "What qualifies, how to filter and look up transactions, how to read a transfer, freshness and limits." },
  { href: "/docs/api/", title: "API reference", text: "The three read-only endpoints, parameters, schemas, cursor pagination and error codes." },
  { href: "/docs/architecture/", title: "Architecture and security", text: "How the indexer, storage, API and edge fit together, and how each piece is protected." },
  { href: "/docs/operations/", title: "Operations", text: "Local development, configuration, deployment, verification, maintenance and rollback." },
  { href: "/docs/history/", title: "Version history", text: "Earlier designs of the system, kept as historical records." },
];

export default function DocsOverview() {
  const threshold = groupInteger(COVERAGE.indexThreshold);
  return (
    <DocsPage
      section="Overview"
      title="Documentation"
      lead="Everything you need to use the monitor, call the API and understand how the system works."
      toc={[
        { id: "what", label: "What it does" },
        { id: "coverage", label: "Coverage" },
        { id: "sections", label: "Sections" },
      ]}
      next={{ href: "/docs/guide/", label: "Product guide" }}
    >
      {MAINTENANCE.paused ? (
        <Callout tone="paused">
          <p>
            Monitoring is paused for maintenance and is expected to resume on {formatLongDate(MAINTENANCE.expectedReturn)}.
          </p>
        </Callout>
      ) : null}

      <H2 id="what">What it does</H2>
      <p>
        Onchain Monitoring Platform is a public, read-only record of large USDC, USDT and USDe transfers on Ethereum mainnet. It
        keeps transfers of {threshold} tokens or more, plus smaller ones by tracked wallets, waits for {COVERAGE.confirmationBlocks} confirmations
        before recording them, keeps {COVERAGE.retentionDays} days of history, and links every record to Etherscan so
        you can check it against the chain.
      </p>
      <p>It serves three kinds of reader:</p>
      <ul>
        <li><strong>Analysts</strong> researching large movements, mints and burns.</li>
        <li><strong>Treasury and operations teams</strong> following tracked wallets or any address, and sharing the same view with colleagues.</li>
        <li><strong>Developers</strong> reading the same records from a small JSON API.</li>
      </ul>
      <p>There is no sign-in and no wallet connection.</p>
      <p>
        The platform is customizable. A deployment can be adapted to support different tokens, tracked wallets,
        thresholds, alerting and integrations.
      </p>

      <H2 id="coverage">Coverage</H2>
      <dl className="facts-table">
        <dt>Network</dt><dd>{COVERAGE.network}, chain ID {COVERAGE.chainId}</dd>
        <dt>Tokens</dt>
        <dd>
          {TOKENS.map(({ symbol, address }) => <div key={symbol}>{symbol} <code>{address}</code></div>)}
        </dd>
        <dt>Qualifies at</dt><dd>{threshold} tokens or more, or 1 token or more for a tracked wallet</dd>
        <dt>Confirmation</dt><dd>{COVERAGE.confirmationBlocks} blocks, about {CONFIRMATION_SECONDS} seconds</dd>
        <dt>Retention</dt><dd>{COVERAGE.retentionDays} days</dd>
        <dt>Estimated delay</dt><dd>Up to about {COVERAGE.pollIntervalSeconds / 60} minutes after the block</dd>
      </dl>
      <p className="small subtle" style={{ fontSize: 14 }}>
        This is the current configuration. Tokens, wallets and thresholds can be changed to suit your needs. The delay estimate is based on the confirmation and refresh intervals.
      </p>

      <H2 id="sections">Sections</H2>
      <div className="stack gap-12" style={{ marginBottom: 20 }}>
        {SECTIONS.map((section) => (
          <Link key={section.href} className="card pad-20 stack gap-4" href={section.href} style={{ color: "var(--text)", textDecoration: "none" }}>
            <span className="h4 row gap-8">{section.title}<Icon name="arrow" size={14} /></span>
            <span className="small muted">{section.text}</span>
          </Link>
        ))}
      </div>
    </DocsPage>
  );
}
