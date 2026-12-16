// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/** The authenticated shell keeps conversation mounted across optional background and Library. */
import { Button, Modal, Typography } from '@heroui/react';
import { ChevronDown } from 'lucide-react';
import { type ReactElement, useEffect, useState } from 'react';
import { languageFlag } from '../../../../config/language-discovery';
import OnboardingGate from '../OnboardingGate';
import '../app.css';
import { useOnboarding } from '../hooks/useOnboarding';
import ChunkBrowserSheet from '../sheets/ChunkBrowserSheet';
import CurriculumSheet from '../sheets/CurriculumSheet';
import LanguageSheet from '../sheets/LanguageSheet';
import WordDetailSheet from '../sheets/WordDetailSheet';
import '../shell.css';
import { AppStateProvider, useAppState } from '../state/AppState';
import DebugTab from '../tabs/DebugTab';
import LibraryTab from '../tabs/LibraryTab';
import ProfileTab from '../tabs/ProfileTab';
import VoiceTab from '../tabs/VoiceTab';
import Sheet from './Sheet';
import TabBar from './TabBar';
import { LocaleContext, localeFor } from '../lib/ui-locale';
import { LingLangBrand, ThemeToggle } from './TopBar';
import { RetentionBanner } from './RetentionNotice';
import { useIsAdmin } from '../hooks/useIsAdmin';

function AppShellInner({ onLogout }: { onLogout: () => void }) {
  const {
    activeTab,
    activeSheet,
    closeSheet,
    setTab,
    openSheet,
    bumpContentVersion,
    debugEnabled,
  } = useAppState();
  const onboarding = useOnboarding();
  const locale = localeFor(onboarding.nativeLang);
  const t = locale.messages;
  const scope = `${onboarding.userId}:${onboarding.targetLang}`;
  const [backgroundScope, setBackgroundScope] = useState<string | null>(null);
  const [dismissedWelcome, setDismissedWelcome] = useState<string | null>(null);
  const showBackground = backgroundScope === scope;
  const openBackground = () => setBackgroundScope(scope);
  const isAdmin = useIsAdmin();
  const canShowDebug = isAdmin && debugEnabled;

  useEffect(() => {
    if (activeTab === 'debug' && !canShowDebug) setTab('voice');
  }, [activeTab, canShowDebug, setTab]);

  if (!onboarding.checked) {
    return <div className="loading-wrap">Loading…</div>;
  }

  if (!onboarding.userId) {
    return (
      <div className="onboarding-wrap">
        <div className="onboarding-card">
          <p role="alert">{onboarding.error || 'Could not load your account.'}</p>
          <Button onPress={() => void onboarding.refresh()}>Retry account</Button>
          <Button variant="secondary" onPress={onLogout}>
            Sign out
          </Button>
        </div>
      </div>
    );
  }

  if (!onboarding.targetLang) {
    return (
      <div className="onboarding-wrap">
        <div className="onboarding-card">
          <Typography.Heading level={2}>I want to learn…</Typography.Heading>
          <Typography.Paragraph style={{ color: 'var(--muted)' }}>
            Pick the language you want to learn to get started.
          </Typography.Paragraph>
          <Button variant="primary" onPress={() => openSheet({ kind: 'language' })}>
            Choose language
          </Button>
          <Button variant="ghost" onPress={onLogout}>
            Sign out
          </Button>
        </div>
        <Sheet>
          {activeSheet?.kind === 'language' && (
            <LanguageSheet
              userId={onboarding.userId}
              currentLang={onboarding.targetLang}
              nativeLang={onboarding.nativeLang}
              onSwitched={onboarding.refresh}
              onClose={closeSheet}
            />
          )}
        </Sheet>
      </div>
    );
  }

  // Admin-only debug surface. This is cosmetic gating — GET /api/runtime
  // enforces the same check server-side, so a forced tab shows nothing.
  let otherTabContent: ReactElement | null = null;
  switch (activeTab) {
    case 'library':
      otherTabContent = (
        <LibraryTab
          userId={onboarding.userId}
          targetLang={onboarding.targetLang}
          key={scope}
          onOpenBackground={openBackground}
        />
      );
      break;
    case 'profile':
      otherTabContent = (
        <ProfileTab
          userId={onboarding.userId}
          nativeLanguage={onboarding.nativeLang}
          targetLanguage={onboarding.targetLang}
          onLogout={onLogout}
          onLanguagesSaved={onboarding.refresh}
        />
      );
      break;
    case 'debug':
      otherTabContent = canShowDebug ? <DebugTab /> : null;
      break;
  }

  return (
    <LocaleContext.Provider value={locale}><div className="app-shell" data-active-tab={activeTab} lang={locale.code} dir={locale.dir}>
      <a className="shell-skip-link" href="#app-content">
        {t.skip}
      </a>
      <aside className="app-sidebar" aria-label="LingLang">
        <LingLangBrand />
        <TabBar showDebug={canShowDebug} layout="sidebar" />
        <div className="sidebar-footer">
          <Button
            variant="ghost"
            className="sidebar-language"
            aria-label={`Change language, currently ${onboarding.languageName}`}
            onPress={() => openSheet({ kind: 'language' })}
          >
            <span className="sidebar-language-flag" aria-hidden="true">
              {languageFlag(onboarding.targetLang)}
            </span>
            <span className="sidebar-language-copy">
              <span className="sidebar-caption">{t.learning}</span>
              <span className="sidebar-language-name">{onboarding.languageName}</span>
              {onboarding.languageBeta && (
                <span className="language-beta-badge" title="Not yet verified end to end">
                  Beta
                </span>
              )}
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </Button>
          <div className="sidebar-account">
            <span className="sidebar-avatar" aria-hidden="true">
              {onboarding.userId.slice(0, 1).toUpperCase()}
            </span>
            <span className="sidebar-user-name">{onboarding.userId}</span>
            <ThemeToggle />
          </div>
        </div>
      </aside>
      <header className="mobile-app-header">
        <LingLangBrand />
        <ThemeToggle />
      </header>
      <main id="app-content" className="app-workspace" tabIndex={-1}>
        <RetentionBanner />
        {activeTab === 'voice' && onboarding.needsOnboarding && dismissedWelcome !== scope && (
          <aside className="background-invitation" aria-label="Welcome">
            <p>
              <strong>{t.welcome}</strong> {t.optional}
            </p>
            <div>
              <Button variant="ghost" onPress={openBackground}>
                {t.background}
              </Button>
              <Button variant="ghost" onPress={() => setDismissedWelcome(scope)}>
                {t.notNow}
              </Button>
            </div>
          </aside>
        )}
        {/* Keep the room and transcript alive when another tab is visible. */}
        <div style={{ display: activeTab === 'voice' ? 'contents' : 'none' }}>
          <VoiceTab userId={onboarding.userId} targetLang={onboarding.targetLang} nativeLang={onboarding.nativeLang} onLanguagesSaved={onboarding.refresh} />
        </div>
        {otherTabContent}
      </main>
      <TabBar showDebug={canShowDebug} />
      <Modal.Backdrop
        isOpen={showBackground}
        onOpenChange={(open) => !open && setBackgroundScope(null)}
      >
        <Modal.Container placement="auto">
          <Modal.Dialog className="background-dialog">
            <Modal.CloseTrigger />
            <Modal.Header>
              <span className="dialog-eyebrow">YOUR STARTING POINT</span>
              <Modal.Heading>Learning background</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {showBackground && (
                <OnboardingGate
                  userId={onboarding.userId}
                  targetLanguage={onboarding.targetLang}
                  languageName={onboarding.languageName!}
                  onComplete={() => void onboarding.refresh()}
                  onSkipToVoice={() => {
                    setBackgroundScope(null);
                    setTab('voice');
                  }}
                  onChangeLanguage={() => {
                    setBackgroundScope(null);
                    openSheet({ kind: 'language' });
                  }}
                />
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      <Sheet>
        {activeSheet?.kind === 'language' ? (
          <LanguageSheet
            userId={onboarding.userId}
            currentLang={onboarding.targetLang}
            nativeLang={onboarding.nativeLang}
            onSwitched={onboarding.refresh}
            onClose={closeSheet}
          />
        ) : activeSheet?.kind === 'curriculum' ? (
          <CurriculumSheet
            userId={onboarding.userId}
            targetLang={onboarding.targetLang}
            onGoToLibrary={() => {
              closeSheet();
              setTab('library');
            }}
            onBrowseParts={(sourceId, sourceTitle) =>
              openSheet({ kind: 'chunkBrowser', sourceId, sourceTitle })
            }
          />
        ) : activeSheet?.kind === 'chunkBrowser' ? (
          <ChunkBrowserSheet
            sourceId={activeSheet.sourceId}
            sourceTitle={activeSheet.sourceTitle}
            onJumped={() => {
              bumpContentVersion();
              closeSheet();
            }}
          />
        ) : activeSheet?.kind === 'wordDetail' ? (
          <WordDetailSheet
            wordId={activeSheet.wordId}
            targetLang={onboarding.targetLang}
            onClose={closeSheet}
          />
        ) : (
          activeSheet && <div>Sheet: {activeSheet.kind}</div>
        )}
      </Sheet>
    </div></LocaleContext.Provider>
  );
}

export default function AppShell({ onLogout }: { onLogout: () => void }) {
  return (
    <AppStateProvider>
      <AppShellInner onLogout={onLogout} />
    </AppStateProvider>
  );
}
