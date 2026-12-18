import { before, after } from 'node:test';

import { setupFixture, teardownFixture } from './fixtures/marketplace-server.mjs';

before(setupFixture);
after(teardownFixture);

// Test order matters: suites that add sources / install plugins run in sequence.
import './suites/health-static.mjs';
import './suites/package-layout.mjs';
import './suites/http-security.mjs';
import './suites/source-store-lifecycle.mjs';
import './suites/plugins-dir.mjs';
import './suites/sources-catalog.mjs';
import './suites/packages-inspect.mjs';
import './suites/packages-install.mjs';
import './suites/sources-manage.mjs';
import './suites/installed-scan.mjs';
import './suites/reveal.mjs';
import './suites/download.mjs';
import './suites/source-format.mjs';
import './suites/installed-manage.mjs';
import './suites/client-i18n.mjs';
import './suites/github-repo-install.mjs';
import './suites/repo-list-sources.mjs';
import './suites/builtin-sources.mjs';
import './suites/subscription-isolation.mjs';
import './suites/source-conflicts.mjs';
import './suites/settings-config.mjs';
import './suites/github-network.mjs';
import './suites/sync-auto-update.mjs';
import './suites/self-update.mjs';
import './suites/storage-manage.mjs';
import './suites/client-settings.mjs';
import './suites/client-logs.mjs';
import './suites/client-refresh.mjs';
import './suites/client-toast.mjs';
import './suites/client-markdown.mjs';
import './suites/logs.mjs';
import './suites/sources-refresh-all.mjs';
import './suites/real-data-guard.mjs';
