import type {
    DeckAppendixEntry, DeckCommitment, DeckMissItem, DeckPlanItem, DeckRecapField,
    DeckRecapItem, DeckRecapSlide, DeckSlide,
} from "./types";

export const DECK_GOAL_HEALTH_LABELS = { "on-track": "On track", "at-risk": "At risk", blocked: "Blocked" };

export const DECK_BULLET_STYLE = { fontSize: 24, indent: 22, paraSpaceAfter: 16 };
export const DECK_BULLET_BOXES = {
    list: { x: 0.65, y: 1.55, w: 12.03, h: 5.3 },
    progress: { x: 0.65, y: 2.65, w: 5.7, h: 2.15 },
    planned: { x: 6.95, y: 3.2, w: 5.7, h: 1.6 },
    details: { x: 0.65, y: 5.05, w: 12.03, h: 1.85 },
};

export const deckSlideGroupId = (slide: DeckSlide): string => slide.part?.groupId ?? slide.id;
export const deckPartLabel = (slide: DeckSlide): string | null =>
    slide.part ? `Part ${slide.part.index} of ${slide.part.count}` : null;

const due = (date: string | null) => date ? ` (due ${date})` : "";
const named = (title: string, copy: string) => title ? `${title}: ${copy}` : copy;
export const plannedItemLine = (item: DeckRecapItem) => item.text + due(item.dueDate);
export const missItemLine = (item: DeckMissItem) =>
    `${named(item.goalTitle, item.text)}${due(item.dueDate)}\nReason: ${item.reason}`;
export const nextPlanLine = (item: DeckPlanItem) => named(item.goalTitle, item.text) + due(item.dueDate);
export const commitmentLine = (item: DeckCommitment) => named(item.goalTitle, item.text);
export const appendixEntryLine = (entry: DeckAppendixEntry) => [
    `${entry.goalTitle} · ${DECK_GOAL_HEALTH_LABELS[entry.statusPill]}`,
    ...(entry.slipCount >= 2 ? [`${entry.slipCount} consecutive slips`] : []),
    ...(entry.metricText !== null ? [entry.metricText] : []),
].join("\n");

const recapFieldLabels: Record<DeckRecapField, string> = { did: "Did", current: "Current", missReason: "Miss reason" };
export const recapFieldLine = (field: DeckRecapField, text: string) => `${recapFieldLabels[field]}: ${text}`;
export const recapEvidenceLine = (titles: readonly string[]) => `Evidence: ${titles.join("; ")}`;

type BulletBox = typeof DECK_BULLET_BOXES[keyof typeof DECK_BULLET_BOXES];
const POINTS_PER_INCH = 72;
// Approximate 24 pt Arial line height. Explicit newlines each add paragraph spacing.
const LINE_HEIGHT = 28;

function glyphWidth(char: string): number {
    if (/\p{Mark}/u.test(char)) return 0;
    if (/[ilI.,'!:|]/.test(char)) return 0.3;
    if (/[MWmw@#%&]/.test(char)) return 0.9;
    if (/[A-Z]/.test(char)) return 0.7;
    return /^[\x00-\x7f]$/.test(char) ? 0.55 : 1;
}

function paragraphLines(text: string, maxWidth: number): number {
    const space = DECK_BULLET_STYLE.fontSize * 0.28;
    let lineWidth = 0;
    let lines = 1;
    for (const word of text.trim().split(/\s+/u)) {
        let wordWidth = 0;
        for (const char of word) wordWidth += glyphWidth(char) * DECK_BULLET_STYLE.fontSize;
        if (lineWidth && lineWidth + space + wordWidth > maxWidth) {
            lines += 1;
            lineWidth = 0;
        }
        if (wordWidth > maxWidth) {
            // PowerPoint can wrap a long unbroken token as well as a sentence.
            const extraLines = Math.ceil(wordWidth / maxWidth) - 1;
            lines += extraLines;
            lineWidth = wordWidth - extraLines * maxWidth;
        } else {
            lineWidth += (lineWidth ? space : 0) + wordWidth;
        }
    }
    return lines;
}

function bulletHeight(text: string, box: BulletBox): number {
    const width = box.w * POINTS_PER_INCH - DECK_BULLET_STYLE.indent;
    return text.split(/\r\n|\r|\n/u).reduce((height, paragraph) =>
        height + paragraphLines(paragraph, width) * LINE_HEIGHT + DECK_BULLET_STYLE.paraSpaceAfter, 0);
}

function heightLimit(box: BulletBox): number {
    return box.h * POINTS_PER_INCH;
}

type RecapCopy = Pick<DeckRecapSlide, DeckRecapField | "planned" | "evidenceTaskTitles">;
type RecapBox = "progress" | "planned" | "details";
interface RecapBlock {
    box: RecapBox;
    line: string;
    put: (part: RecapCopy) => void;
}

function recapParts(slide: DeckRecapSlide, metric: string | null): DeckRecapSlide[] {
    const boxes = DECK_BULLET_BOXES;
    const metricHeight = metric === null ? 0 : bulletHeight(metric, boxes.details);
    const blocks: RecapBlock[] = [];
    for (const field of ["did", "current"] as const) {
        if (slide[field]) {
            blocks.push({ box: "progress", line: recapFieldLine(field, slide[field]), put: part => { part[field] = slide[field]; } });
        }
    }
    for (const item of slide.planned) {
        blocks.push({ box: "planned", line: plannedItemLine(item), put: part => { part.planned.push(item); } });
    }
    if (slide.missReason) {
        blocks.push({ box: "details", line: recapFieldLine("missReason", slide.missReason), put: part => { part.missReason = slide.missReason; } });
    }
    if (slide.evidenceTaskTitles.length) {
        blocks.push({ box: "details", line: recapEvidenceLine(slide.evidenceTaskTitles), put: part => { part.evidenceTaskTitles = slide.evidenceTaskTitles; } });
    }

    const newCopy = (): RecapCopy => ({ did: "", current: "", planned: [], missReason: "", evidenceTaskTitles: [] });
    const newHeights = () => ({ progress: 0, planned: 0, details: metricHeight });
    const parts: RecapCopy[] = [];
    let copy = newCopy();
    let heights = newHeights();
    let blockCount = 0;
    function finishPart() {
        if (blockCount) parts.push(copy);
        copy = newCopy();
        heights = newHeights();
        blockCount = 0;
    }
    for (const block of blocks) {
        const box = boxes[block.box];
        const height = bulletHeight(block.line, box);
        const limit = heightLimit(box);
        if (heights[block.box] + height > limit) finishPart();
        block.put(copy);
        blockCount += 1;
        heights[block.box] += height;
        if (heights[block.box] > limit) finishPart();
    }
    finishPart();
    if (parts.length <= 1) return [slide];
    return parts.map((part, index) => ({
        ...slide,
        ...part,
        partFields: (["did", "current", "missReason"] as const).filter(field =>
            part[field] || (index === 0 && !slide[field])),
    }));
}

function listParts<T>(items: T[], line: (item: T) => string): T[][] {
    const box = DECK_BULLET_BOXES.list;
    const limit = heightLimit(box);
    const parts: T[][] = [];
    let part: T[] = [];
    let used = 0;
    for (const item of items) {
        const height = bulletHeight(line(item), box);
        if (part.length && used + height > limit) {
            parts.push(part);
            part = [];
            used = 0;
        }
        part.push(item);
        used += height;
    }
    if (part.length) parts.push(part);
    return parts;
}

/** Split only at build time, using the same bullet text and boxes as the export. */
export function splitDeckSlide(slide: DeckSlide, recapMetric: string | null = null): DeckSlide[] {
    let parts: DeckSlide[];
    switch (slide.kind) {
        case "title":
        case "progress":
            return [slide];
        case "recap":
            parts = recapParts(slide, recapMetric);
            break;
        case "misses":
            parts = listParts(slide.items, missItemLine).map(items => ({ ...slide, items }));
            break;
        case "next-plans":
            parts = listParts(slide.items, nextPlanLine).map(items => ({ ...slide, items }));
            break;
        case "closing":
            parts = listParts(slide.commitments, commitmentLine).map(commitments => ({ ...slide, commitments }));
            break;
        case "appendix":
            parts = listParts(slide.entries, appendixEntryLine).map(entries => ({
                ...slide, entries, builtGoalIds: entries.map(entry => entry.goalId),
            }));
            break;
    }
    if (parts.length <= 1) return [slide];
    return parts.map((part, index) => ({
        ...part,
        id: `${slide.id}:${index + 1}`,
        part: {
            groupId: slide.id, index: index + 1, count: parts.length,
            originalTitle: slide.title, originalNotes: slide.notes,
        },
    }));
}
