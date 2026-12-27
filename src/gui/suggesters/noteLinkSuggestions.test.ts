// @vitest-environment jsdom
import { installObsidianDomHelpers } from "../../../tests/vitest-setup";
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import type { App, TFile, Vault, MetadataCache, Workspace, Plugin } from 'obsidian';
import { TFile as RuntimeTFile } from 'obsidian';
import { FileIndex } from '../../utils/vaultIndex/FileIndex';
import type { SearchResult } from '../../utils/vaultIndex/FileIndex';
import { readInputPromptContext } from '../inputPromptContext';
import type { InputPromptSuggestion } from '../../types/inputPrompt';
import { noteLinkSuggestions } from './noteLinkSuggestions';
import { PromptSuggester } from './promptSuggester';

beforeEach(() => {
    HTMLElement.prototype.scrollIntoView ??= vi.fn();
});

vi.mock("../../quickAddInstance", () => ({
    getQuickAddInstance: () => ({
        registerEvent: vi.fn(),
    }),
    setQuickAddInstance: vi.fn(),
}));

// Mock Plugin
const mockPlugin = {
    registerEvent: vi.fn(),
} as unknown as Plugin;

// Mock Obsidian types
const mockApp = {
    vault: {
        getFiles: vi.fn(),
        getMarkdownFiles: vi.fn(),
        getAbstractFileByPath: vi.fn(),
        on: vi.fn(),
    } as unknown as Vault,
    metadataCache: {
        getFileCache: vi.fn(),
        resolvedLinks: {},
        unresolvedLinks: {},
        on: vi.fn(),
    } as unknown as MetadataCache,
    workspace: {
        on: vi.fn(),
    } as unknown as Workspace,
};

function createMockFile(path: string, basename: string): TFile {
    return {
        path,
        basename,
        name: basename,
        extension: path.split('.').pop() || 'md',
        parent: null,
        vault: mockApp.vault,
        stat: {
            mtime: Date.now(),
            ctime: Date.now(),
            size: 100,
        },
    } as TFile;
}

function createIndexedFile(path: string, basename: string) {
    return {
        path,
        pathNormalized: path.toLowerCase(),
        basename,
        basenameNormalized: basename.toLowerCase(),
        aliases: [],
        aliasesNormalized: [],
        headings: [],
        blockIds: [],
        tags: [],
        modified: Date.now(),
        folder: path.includes('/') ? path.split('/').slice(0, -1).join('/') : '',
    };
}

function createRuntimeFile(path: string, basename: string): TFile {
    const file = new RuntimeTFile();
    file.path = path;
    file.basename = basename;
    file.name = path.split('/').pop() ?? basename;
    file.extension = path.split('.').pop() ?? 'md';
    file.parent = null;
    (file as TFile).stat = {
        ctime: 0,
        mtime: new Date('2024-01-01T00:00:00Z').getTime(),
        size: 1,
    };
    return file as TFile;
}

function expectNoPayloadDom(el: HTMLElement): void {
    expect(el.querySelector('img, script, svg')).toBeNull();
    expect((globalThis as typeof globalThis & { __qaXss?: number }).__qaXss)
        .toBeUndefined();
}

/** What `[[` offers at the end of `text`, or at `cursor`. */
function suggest(app: App, text: string, cursor = text.length): InputPromptSuggestion[] {
    const inputEl = document.createElement('input');
    inputEl.value = text;
    inputEl.setSelectionRange(cursor, cursor);
    return (noteLinkSuggestions(app)(readInputPromptContext(inputEl)) ?? []) as InputPromptSuggestion[];
}

describe('Note link ranking - Issue #838 and #839', () => {
    let fileIndex: FileIndex;
    let files: TFile[];

    beforeEach(async () => {
        // Reset the singleton instance
        FileIndex.destroyInstance();
        // Setup test files that reproduce the issues
        files = [
            // Issue #838 - exact short identifier should appear first
            createMockFile('Notes/gbtJAG5KAO1NU4KdDKzMe.md', 'gbtJAG5KAO1NU4KdDKzMe'),
            createMockFile('Archive/General Business Terms.md', 'General Business Terms'),
            createMockFile('Projects/GBT Analysis.md', 'GBT Analysis'),
            
            // Issue #839 - exact title match should be first
            createMockFile('Daily/2024-01-15.md', '2024-01-15'),
            createMockFile('Templates/Daily Note Template.md', 'Daily Note Template'),
            createMockFile('Archive/2024-01-15-meeting.md', '2024-01-15-meeting'),
            
            // Additional test cases
            createMockFile('Notes/Planning.md', 'Planning'),
            createMockFile('Notes/Plan.md', 'Plan'),
            createMockFile('Projects/Project Planning Guide.md', 'Project Planning Guide'),
        ];

        vi.mocked(mockApp.vault.getFiles).mockReturnValue(files);
        vi.mocked(mockApp.vault.getMarkdownFiles).mockReturnValue(files);
        vi.mocked(mockApp.metadataCache.getFileCache).mockReturnValue(null);

        fileIndex = FileIndex.getInstance(mockApp as App, mockPlugin);
        await fileIndex.ensureIndexed();
    });

    describe('Issue #838 - Short exact identifiers appear first', () => {
        it('should rank exact basename match first even with short cryptic names', () => {
            const query = 'gbtJAG5KAO1NU4KdDKzMe';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.path).toBe('Notes/gbtJAG5KAO1NU4KdDKzMe.md');
            expect(results[0].file.basename).toBe('gbtJAG5KAO1NU4KdDKzMe');
        });

        it('should rank exact match first even when other files have similar prefixes', () => {
            const query = 'gbt';
            const results = fileIndex.search(query);
            
            // Files starting with 'gbt' should be prioritized
            const topResults = results.slice(0, 2);
            const gbtFiles = topResults.filter(f => f.file.basename.toLowerCase().startsWith('gbt'));
            expect(gbtFiles.length).toBeGreaterThan(0);
        });
    });

    describe('Issue #838 - Unresolved links rank by how well they match', () => {
        function vaultApp(names: string[], unresolved: string[]) {
            FileIndex.destroyInstance();
            const vaultFiles = names.map(name => createMockFile(`${name}.md`, name.split('/').pop()!));
            vi.mocked(mockApp.vault.getMarkdownFiles).mockReturnValue(vaultFiles);
            return {
                ...mockApp,
                metadataCache: {
                    ...mockApp.metadataCache,
                    unresolvedLinks: {
                        'Journal/2025-07-05.md': Object.fromEntries(unresolved.map(link => [link, 1])),
                    },
                },
            } as unknown as App;
        }

        async function searchVault(names: string[], unresolved: string[], query: string, currentFolder?: string) {
            const index = FileIndex.getInstance(vaultApp(names, unresolved), mockPlugin);
            await index.ensureIndexed();
            return index.search(query, { currentFolder }).map(result => result.displayText);
        }

        it('puts an unresolved prefix match above weak fuzzy matches of existing notes', async () => {
            const results = await searchVault(
                ['Ideas/Move Fast', 'Movies/Clover Field', 'Books/Glove Theory', 'Movies/Love Actually'],
                ['Love Triangle'],
                'Love T',
            );

            expect(results[0]).toBe('Love Triangle');
            // Fuzzy matches are ordered by match quality, not vault order.
            expect(results.indexOf('Glove Theory')).toBeLessThan(results.indexOf('Move Fast'));
        });

        it('keeps an existing note ahead of an unresolved link in a better tier', async () => {
            const results = await searchVault(['Notes/Love'], ['Love Triangle'], 'Love');

            expect(results).toEqual(['Love', 'Love Triangle']);
        });

        it('does not drop a good unresolved match behind many weaker ones', async () => {
            const weaker = Array.from({ length: 30 }, (_, i) => `Topic ${i} lo`);
            const results = await searchVault([], [...weaker, 'Love Triangle'], 'lo');

            expect(results[0]).toBe('Love Triangle');
        });

        it('ranks a folder-qualified unresolved link by its last segment', async () => {
            const results = await searchVault(['Notes/Love Triangle'], ['Projects/Love'], 'Love');

            expect(results).toEqual(['Projects/Love', 'Love Triangle']);
            expect(await searchVault([], ['Archive/Love', 'Projects/Love'], 'Love', 'Projects'))
                .toEqual(['Projects/Love', 'Archive/Love']);
        });

        it('ranks by the full path when the query names a folder', async () => {
            const results = await searchVault([], ['Archive/Projects/Love', 'Projects/Love'], 'Projects/Love');

            expect(results).toEqual(['Projects/Love', 'Archive/Projects/Love']);
        });

        it('looks up headings in an existing note, not a better-ranked unresolved link', async () => {
            const app = vaultApp(['Notes/Love Triangle Notes'], ['Love Triangle']);
            vi.mocked(mockApp.metadataCache.getFileCache).mockImplementation(file =>
                (file.basename === 'Love Triangle Notes' ? { headings: [{ heading: 'Plot' }] } : null) as any);
            await FileIndex.getInstance(app, mockPlugin).ensureIndexed();

            const noteApp = { ...app, workspace: { on: vi.fn(), getActiveFile: vi.fn(() => null) } } as unknown as App;
            expect(suggest(noteApp, '[[Love T#').map(({ label }) => label)).toEqual(['Love Triangle Notes#Plot']);
        });
    });

    describe('Issue #839 - Exact title matches always rank first', () => {
        it('should rank exact basename match as #1 result', () => {
            const query = '2024-01-15';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.path).toBe('Daily/2024-01-15.md');
            expect(results[0].file.basename).toBe('2024-01-15');
        });

        it('should rank exact match first even with longer similar files', () => {
            const query = 'Plan';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.path).toBe('Notes/Plan.md');
            expect(results[0].file.basename).toBe('Plan');
            
            // Planning.md should come after Plan.md
            const planningIndex = results.findIndex(f => f.file.basename === 'Planning');
            expect(planningIndex).toBeGreaterThan(0);
        });
    });

    describe('Tier-based ranking', () => {
        it('should separate exact matches from fuzzy matches', () => {
            const query = 'Daily Note Template';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.path).toBe('Templates/Daily Note Template.md');
            expect(results[0].file.basename).toBe('Daily Note Template');
        });

        it('should prioritize prefix matches over fuzzy matches', () => {
            const query = 'Plan';
            const results = fileIndex.search(query);
            
            // Expect: 1. Plan.md (exact), 2. Planning.md (prefix), 3. Project Planning Guide.md (contains)
            expect(results[0].file.basename).toBe('Plan');
            expect(results[1].file.basename).toBe('Planning');
            
            const projectPlanningIndex = results.findIndex(f => f.file.basename === 'Project Planning Guide');
            expect(projectPlanningIndex).toBeGreaterThan(1);
        });
    });

    describe('Case insensitive matching', () => {
        it('should find exact matches regardless of case', () => {
            const query = 'PLAN';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.basename).toBe('Plan');
        });

        it('should handle mixed case queries', () => {
            const query = 'gBtJaG5kao1nu4kddkzme';
            const results = fileIndex.search(query);
            
            expect(results.length).toBeGreaterThan(0);
            expect(results[0].file.basename).toBe('gbtJAG5KAO1NU4KdDKzMe');
        });
    });
    
    describe('Basename-exact vs Alias-exact ranking', () => {
        it('should rank basename-exact match before alias-exact match', async () => {
            // Reset the singleton instance
            FileIndex.destroyInstance();
            
            // Create files where one has the query as basename, another as alias
            const testFiles = [
                createMockFile('Notes/MyFile.md', 'MyFile'),
                createMockFile('Notes/Test.md', 'Test'), // Will have 'MyFile' as alias
            ];
            
            // Mock metadata to add alias
            vi.mocked(mockApp.metadataCache.getFileCache).mockImplementation((file: TFile) => {
                if (file.basename === 'Test') {
                    return {
                        frontmatter: {
                            aliases: ['MyFile'] // Exact match for query
                        }
                    };
                }
                return null;
            });
            
            vi.mocked(mockApp.vault.getFiles).mockReturnValue(testFiles);
            vi.mocked(mockApp.vault.getMarkdownFiles).mockReturnValue(testFiles);
            
            const testIndex = FileIndex.getInstance(mockApp as App, mockPlugin);
            await testIndex.ensureIndexed();
            
            const query = 'MyFile';
            const results = testIndex.search(query);
            
            // Should find both files
            expect(results.length).toBeGreaterThanOrEqual(2);
            
            // Basename-exact should be first
            expect(results[0].file.basename).toBe('MyFile');
            expect(results[0].matchType).toBe('exact');
            
            // Alias-exact should be second
            const aliasMatch = results.find(r => r.file.basename === 'Test');
            expect(aliasMatch).toBeDefined();
            expect(aliasMatch!.matchType).toBe('alias');
            
            // Verify ordering
            const basenameIndex = results.findIndex(r => r.file.basename === 'MyFile');
            const aliasIndex = results.findIndex(r => r.file.basename === 'Test');
            expect(basenameIndex).toBeLessThan(aliasIndex);
        });
    });

    describe('Issue #509 - Duplicate aliases should show multiple files', () => {
        it('should return all files that share the same exact alias', async () => {
            // Reset the singleton instance
            FileIndex.destroyInstance();

            const testFiles = [
                createMockFile('Notes/Caleb.md', 'Caleb'),
                createMockFile('Notes/Zeb.md', 'Zeb'),
            ];

            vi.mocked(mockApp.metadataCache.getFileCache).mockImplementation((file: TFile) => {
                if (file.basename === 'Caleb' || file.basename === 'Zeb') {
                    return {
                        frontmatter: {
                            aliases: ['doctor']
                        }
                    };
                }
                return null;
            });

            vi.mocked(mockApp.vault.getFiles).mockReturnValue(testFiles);
            vi.mocked(mockApp.vault.getMarkdownFiles).mockReturnValue(testFiles);

            const testIndex = FileIndex.getInstance(mockApp as App, mockPlugin);
            await testIndex.ensureIndexed();

            const results = testIndex.search('doctor');
            expect(results.length).toBeGreaterThanOrEqual(2);

            const doctorMatches = results.filter(r => r.matchType === 'alias' && r.displayText === 'doctor');
            expect(doctorMatches.some(r => r.file.basename === 'Caleb')).toBe(true);
            expect(doctorMatches.some(r => r.file.basename === 'Zeb')).toBe(true);
        });
    });
});

describe('noteLinkSuggestions', () => {
    const payload = '<img src=x onerror=globalThis.__qaXss=1>';
    const note = createRuntimeFile(`Notes/${payload}.md`, payload);
    const generateMarkdownLink = vi.fn((file: TFile, _source: string, _sub: string, alias: string) =>
        alias ? `[[${file.basename}|${alias}]]` : `[[${file.basename}]]`);
    const app = {
        dom: { appContainerEl: document.body },
        keymap: { pushScope: vi.fn(), popScope: vi.fn() },
        workspace: { getActiveFile: vi.fn(() => null), on: vi.fn(() => ({})) },
        fileManager: { getNewFileParent: vi.fn(() => ({ path: '' })), generateMarkdownLink },
        vault: {
            getAbstractFileByPath: vi.fn((path: string) => (path === note.path ? note : null)),
            getFiles: vi.fn(() => [createRuntimeFile('Files/plan.png', 'plan')]),
            getMarkdownFiles: vi.fn(() => []),
            on: vi.fn(),
        },
        metadataCache: { on: vi.fn(), getFileCache: vi.fn(), unresolvedLinks: {} },
    } as unknown as App;
    const result = (matchType: SearchResult['matchType'], displayText: string): SearchResult => ({
        file: createIndexedFile(note.path, payload), score: 0, matchType, displayText,
    });
    let search: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        delete (globalThis as typeof globalThis & { __qaXss?: number }).__qaXss;
        FileIndex.destroyInstance();
        search = vi.spyOn(FileIndex.prototype, 'search').mockReturnValue([result('exact', payload)]);
        generateMarkdownLink.mockClear();
    });
    afterEach(() => {
        search.mockRestore();
        vi.useRealTimers();
        document.body.replaceChildren();
    });

    it.each([
        { matchType: 'exact', displayText: payload, inserts: `[[${payload}]]` },
        { matchType: 'fuzzy', displayText: payload, inserts: `[[${payload}]]` },
        { matchType: 'alias', displayText: 'Nick', inserts: `[[${payload}|Nick]]` },
        { matchType: 'heading', displayText: `Source#${payload}`, inserts: `[[Source#${payload}]]` },
        { matchType: 'block', displayText: `Source#^${payload}`, inserts: `[[Source#^${payload}]]` },
        { matchType: 'unresolved', displayText: `${payload}.md`, inserts: `[[${payload}]]` },
    ] as const)('draws vault text as text, and inserts $inserts for $matchType', ({ matchType, displayText, inserts }) => {
        search.mockReturnValue([result(matchType, displayText)]);
        const text = 'before [[no after';
        const [row] = suggest(app, text, 'before [[no'.length);

        expect(row.insertText).toBe(inserts);
        expect(row.replace).toMatchObject({ start: 7, end: 11 });
        const el = document.createElement('div');
        row.render!(el);
        expect(el.textContent).toContain(payload);
        expectNoPayloadDom(el);
    });

    it('highlights the typed part of a heading', () => {
        search.mockReturnValue([result('heading', 'Source#Danger zone')]);
        const el = document.createElement('div');
        suggest(app, '[[#dang')[0].render!(el);
        expect(el.querySelector('mark.qa-highlight')?.textContent).toBe('Dang');
    });

    it('builds a link only for the note that is picked', () => {
        search.mockReturnValue(Array.from({ length: 500 }, () => result('exact', payload)));
        const rows = suggest(app, '[[');
        expect(generateMarkdownLink).not.toHaveBeenCalled();
        void rows[3].insertText;
        expect(generateMarkdownLink).toHaveBeenCalledTimes(1);
    });

    it('offers attachments right after ![[, and notes again in a later [[', () => {
        expect(suggest(app, '![[pl').map(({ label, insertText }) => [label, insertText]))
            .toEqual([['plan.png', '[[plan.png]]']]);
        expect(suggest(app, '![[plan.png]] and [[no').map(({ label }) => label)).toEqual([payload]);
    });

    it('offers nothing outside an open link', () => {
        expect(suggest(app, 'see [[Note]] now')).toEqual([]);
    });

    it.each(['mouseleave', 'close'])('shows the hover tooltip in the list\'s own window and drops it on %s', async (how) => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        const popout = frame.contentDocument!;
        installObsidianDomHelpers(frame.contentWindow!);
        const inputEl = popout.body.appendChild(popout.createElement('input'));
        inputEl.value = '[[';
        inputEl.setSelectionRange(2, 2);
        inputEl.focus();
        const suggester = new PromptSuggester(app, inputEl, [noteLinkSuggestions(app)]);
        await suggester.onInputChanged();
        const row = popout.querySelector<HTMLElement>('.suggestion-item')!;
        expect(document.querySelector('.suggestion-item')).toBeNull();

        await new Promise((resolve) => {
            row.dispatchEvent(new MouseEvent('mouseenter'));
            setTimeout(resolve, 250);
        });
        const tooltip = popout.querySelector<HTMLElement>('.qa-file-tooltip')!;
        expect(tooltip.textContent).toContain(`Path: ${note.path}`);
        expectNoPayloadDom(tooltip);

        if (how === 'close') suggester.close();
        else row.dispatchEvent(new MouseEvent('mouseleave'));
        expect(popout.querySelector('.qa-file-tooltip')).toBeNull();
        suggester.destroy();
    });
});

describe('Note link ranking - Substring search with long aliases', () => {
    let fileIndex: FileIndex;
    let files: TFile[];

    beforeEach(async () => {
        // Reset the singleton instance
        FileIndex.destroyInstance();
        
        // Create generic test files that demonstrate the substring matching issue
        files = [
            createMockFile('Projects/Project Alpha.md', 'Project Alpha'),
            createMockFile('Projects/Project Beta Documentation.md', 'Project Beta Documentation'),
            createMockFile('Archive/Old Project Notes.md', 'Old Project Notes'),
            createMockFile('Planning/2025 Project Roadmap.md', '2025 Project Roadmap'),
            createMockFile('References/Project Management Guide.md', 'Project Management Guide'),
            createMockFile('Daily/2024-03-15.md', '2024-03-15'),
            createMockFile('Templates/Project Template.md', 'Project Template'),
        ];
        
        // Add aliases to simulate files with very long aliases
        vi.mocked(mockApp.metadataCache.getFileCache).mockImplementation((file: TFile) => {
            if (file.basename === 'Project Beta Documentation') {
                return {
                    frontmatter: {
                        aliases: ['Complete documentation for Project Beta including all technical specifications and implementation details']
                    }
                };
            }
            if (file.basename === '2024-03-15') {
                return {
                    frontmatter: {
                        aliases: ['Daily review of all ongoing projects and their current status updates']
                    }
                };
            }
            if (file.basename === 'Old Project Notes') {
                return {
                    frontmatter: {
                        aliases: ['Archived notes from previous projects that might be useful for reference']
                    }
                };
            }
            return null;
        });

        vi.mocked(mockApp.vault.getFiles).mockReturnValue(files);
        vi.mocked(mockApp.vault.getMarkdownFiles).mockReturnValue(files);

        fileIndex = FileIndex.getInstance(mockApp as App, mockPlugin);
        await fileIndex.ensureIndexed();
    });

    it('should prioritize basename substring matches over long alias matches', () => {
        const query = 'project';
        const results = fileIndex.search(query);
        
        // Files with "project" in the basename should appear before alias matches
        const projectAlpha = results.findIndex(r => r.file.basename === 'Project Alpha');
        const projectRoadmap = results.findIndex(r => r.file.basename === '2025 Project Roadmap');
        
        // Files that only match via long aliases should appear later
        const dailyNote = results.findIndex(r => r.file.basename === '2024-03-15');
        
        if (dailyNote !== -1) {
            expect(projectAlpha).toBeLessThan(dailyNote);
            expect(projectRoadmap).toBeLessThan(dailyNote);
        }
        
        // Verify that basename matches score better than alias matches
        const basenameMatches = results.filter(r => r.file.basename.toLowerCase().includes('project'));
        const aliasOnlyMatches = results.filter(r => 
            r.matchType === 'alias' && !r.file.basename.toLowerCase().includes('project')
        );
        
        if (basenameMatches.length > 0 && aliasOnlyMatches.length > 0) {
            const worstBasenameScore = Math.max(...basenameMatches.map(m => m.score));
            const bestAliasScore = Math.min(...aliasOnlyMatches.map(m => m.score));
            expect(worstBasenameScore).toBeLessThan(bestAliasScore); // Lower score = better ranking
        }
    });
});
