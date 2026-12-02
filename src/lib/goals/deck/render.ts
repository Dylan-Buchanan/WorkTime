import type PptxGenJS from "pptxgenjs";
import { buildSeriesSvg, rasterizeSvgToPng } from "./chart";
import { sanitizeDownloadFileName } from "./delivery";
import { metricTextOf, otherProjectsGoalLabel, suggestedSecondsForSlides, visibleDeckSlides } from "./plan";
import {
    appendixEntryLine, commitmentLine, DECK_BULLET_BOXES, DECK_BULLET_STYLE, DECK_GOAL_HEALTH_LABELS,
    deckPartLabel, missItemLine, nextPlanLine, plannedItemLine, recapEvidenceLine, recapFieldLine,
} from "./slideParts";
import type { DeckPlan, DeckRecapSlide, DeckSlide } from "./types";

const STATUS_FILL = { "on-track": "DCFCE7", "at-risk": "FEF3C7", blocked: "FEE2E2" };
const TEXT = "1E293B";
const WIDTH = 13.333333;
type Slide = PptxGenJS.Slide;

function text(slide: Slide, copy: string, x: number, y: number, w: number, h: number, size = 22) {
    slide.addText(copy, {
        x, y, w, h, fontSize: size, fontFace: "Arial", color: TEXT,
        margin: 0, valign: "top", fit: "shrink",
    });
}

function bullets(slide: Slide, lines: string[], box = DECK_BULLET_BOXES.list) {
    if (lines.length === 0) return;
    const { fontSize, indent, paraSpaceAfter } = DECK_BULLET_STYLE;
    slide.addText(lines.map(line => ({ text: line, options: { bullet: { indent }, breakLine: true } })), {
        ...box, fontFace: "Arial", fontSize, color: TEXT,
        margin: 0, valign: "top", paraSpaceAfter, fit: "shrink",
    });
}

function recap(slide: Slide, source: DeckRecapSlide) {
    const hasDistinctGoalTitle = source.part && source.title !== source.goalTitle;
    if (!source.part || hasDistinctGoalTitle) {
        text(slide, source.goalTitle, 0.65, source.part ? 1.55 : 1.3, 12.03, source.part ? 0.42 : 0.45, 24);
    }
    const healthY = hasDistinctGoalTitle ? 2.02 : 1.85;
    slide.addText(DECK_GOAL_HEALTH_LABELS[source.statusPill], {
        x: 0.65, y: healthY, w: 2.15, h: 0.45, fontSize: 20, bold: true,
        fontFace: "Arial", color: TEXT, fill: { color: STATUS_FILL[source.statusPill] },
        margin: 5, align: "center",
    });
    const cues = [
        ...(source.projectLabel ? [source.projectLabel] : []),
        ...(source.achievedInPeriod ? ["Achieved this period"] : []),
        ...(source.slipBadge ? [`${source.slipCount} consecutive slips`] : []),
        ...(source.habitStreak !== null && source.habitStreak >= 2 ? [`hit target ${source.habitStreak} periods running`] : []),
    ];
    text(slide, cues.join(" · "), 3.05, healthY, 9.6, 0.5, 20);
    const progress = (["did", "current"] as const)
        .filter(field => !source.part || source[field])
        .map(field => recapFieldLine(field, source[field]));
    bullets(slide, progress, DECK_BULLET_BOXES.progress);
    if (!source.part || source.planned.length) {
        text(slide, "Planned", 6.95, 2.65, 5.7, 0.45, 24);
        bullets(slide, source.planned.map(plannedItemLine), DECK_BULLET_BOXES.planned);
    }
    const metricText = metricTextOf(source.metric);
    const details = [
        ...(source.missReason ? [recapFieldLine("missReason", source.missReason)] : []),
        ...(metricText !== null ? [metricText] : []),
        ...(source.evidenceTaskTitles.length ? [recapEvidenceLine(source.evidenceTaskTitles)] : []),
    ];
    bullets(slide, details, DECK_BULLET_BOXES.details);
}

async function renderSlide(slide: Slide, source: DeckSlide) {
    switch (source.kind) {
        case "title": {
            let cursor = 1.8;
            if (source.trackerName !== source.title) {
                text(slide, source.trackerName, 0.65, cursor, 12.03, 0.7, 32);
                cursor += 0.7;
            }
            if (source.projectName !== null) {
                text(slide, source.projectName, 0.65, cursor, 12.03, 0.5, 26);
                cursor += 0.55;
            }
            if (source.otherProjectsGoalCount > 0) {
                text(slide, otherProjectsGoalLabel(source.otherProjectsGoalCount), 0.65, cursor, 12.03, 0.4, 20);
                cursor += 0.45;
            }
            text(slide, source.purpose, 0.65, Math.max(cursor, 2.95), 12.03, 1.6, 28);
            text(slide, `${source.periodLabel}\n${source.periodRangeLabel}`, 0.65, 5.3, 12.03, 1.1, 24);
            break;
        }
        case "recap": recap(slide, source); break;
        case "misses":
            bullets(slide, source.items.length ? source.items.map(missItemLine) : ["No missed plans recorded."]);
            break;
        case "next-plans":
            bullets(slide, source.items.length ? source.items.map(nextPlanLine) : ["No plans recorded."]);
            break;
        case "closing":
            bullets(slide, source.commitments.map(commitmentLine));
            break;
        case "appendix":
            bullets(slide, source.entries.map(appendixEntryLine));
            break;
        case "progress": {
            const series = source.series.filter(item => item.points.length >= 2);
            if (!series.length) text(slide, "No status history is available yet.", 0.65, 1.55, 12.03, 0.8, 24);
            const columns = series.length === 1 ? 1 : 2;
            const rows = Math.ceil(series.length / columns);
            const cellW = 12.03 / columns;
            const cellH = 5.45 / rows;
            const headerH = Math.min(0.45, cellH * 0.25);
            const gap = Math.min(0.05, cellH * 0.05);
            for (const [index, item] of series.entries()) {
                const svg = buildSeriesSvg(item);
                if (svg === null) continue;
                const data = await rasterizeSvgToPng(svg);
                const x = 0.65 + (index % columns) * cellW;
                const y = 1.4 + Math.floor(index / columns) * cellH;
                text(slide, item.goalTitle, x, y, cellW - 0.2, headerH, 22);
                const w = Math.min(cellW - 0.2, (cellH - headerH - gap) * 1000 / 360);
                slide.addImage({ data, x, y: y + headerH + gap, w, h: w * 360 / 1000, altText: `${item.goalTitle}: ${item.label}` });
            }
            break;
        }
    }
}

export function deckFileName(plan: DeckPlan): string {
    return sanitizeDownloadFileName(`${plan.trackerName}-${plan.period.periodStart}.pptx`);
}

/** The library is loaded only when an export is requested. No file is retained. */
export async function renderDeck(plan: DeckPlan): Promise<{ blob: Blob; fileName: string }> {
    const { default: Pptx } = await import("pptxgenjs");
    const presentation = new Pptx();
    presentation.layout = "LAYOUT_WIDE";
    presentation.author = "WorkTime";
    presentation.title = plan.trackerName;
    presentation.subject = "Goals period review";
    const sources = visibleDeckSlides(plan);
    const timings = suggestedSecondsForSlides(sources);
    for (const [index, source] of sources.entries()) {
        const slide = presentation.addSlide();
        slide.background = { color: "FAFAF9" };
        if (source.part || !(source.kind === "recap" && source.goalTitle === source.title)) {
            text(slide, source.title, 0.65, 0.45, WIDTH - 1.3, 0.7, 36);
        }
        const subtitle = deckPartLabel(source);
        if (subtitle) text(slide, subtitle, 0.65, 1.18, 12.03, 0.33, 20);
        await renderSlide(slide, source);
        slide.addNotes(`${source.notes}\n\nSuggested time: ${timings[index]} seconds.`);
    }
    const blob = await presentation.write({ outputType: "blob" });
    if (!(blob instanceof Blob)) throw new Error("The deck renderer did not produce a Blob");
    return { blob, fileName: deckFileName(plan) };
}
