import { Link, Outlet, createRootRoute } from '@tanstack/react-router';
import { cn } from '@/lib/cn.ts';

/**
 * The shell.
 *
 * No authentication and no fictional business workflow. Eight pages, each one
 * showing a measurement the project actually makes — a dashboard with a login
 * screen and an invented approvals queue would be padding around the only
 * thing worth looking at.
 */

const PAGES = [
  { to: '/', label: 'Eval dashboard' },
  { to: '/playground', label: 'Playground' },
  { to: '/runs', label: 'Run detail' },
  { to: '/corpus', label: 'Corpus' },
  { to: '/calibration', label: 'Calibration' },
  { to: '/cost', label: 'Cost' },
  { to: '/judge', label: 'Judge' },
  { to: '/methodology', label: 'Methodology' },
] as const;

function Shell() {
  return (
    <div className="min-h-dvh">
      <nav className="border-b border-line bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1 gap-y-1 px-5 py-2">
          <span className="me-4 text-sm font-semibold tracking-tight">Qiyas</span>
          {PAGES.map((page) => (
            <Link
              key={page.to}
              to={page.to}
              className={cn(
                'rounded-md px-2.5 py-1.5 text-xs text-muted transition-colors hover:bg-line/50 hover:text-ink',
              )}
              activeProps={{ className: 'bg-line/70 text-ink font-medium' }}
              activeOptions={{ exact: page.to === '/' }}
            >
              {page.label}
            </Link>
          ))}
        </div>
      </nav>
      <main className="mx-auto max-w-6xl px-5 py-8">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-6xl px-5 pb-10 text-xs leading-relaxed text-muted">
        Every number here is one provider&rsquo;s model on one date, measured against a committed
        corpus. The provenance header in each evidence file records which.
      </footer>
    </div>
  );
}

export const Route = createRootRoute({ component: Shell });
