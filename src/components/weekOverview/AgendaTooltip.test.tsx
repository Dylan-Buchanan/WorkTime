import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgendaTooltip, useAgendaTooltip } from "./AgendaTooltip";

const CONTENT = {
    title: "Write spec",
    rows: [
        { label: "Project", value: "Acme" },
        { label: "Time", value: "09:00–10:00" },
    ],
};

const Probe: React.FC = () => {
    const { tooltip, bind } = useAgendaTooltip();
    return (
        <div>
            <button type="button" {...bind(CONTENT)}>Entry</button>
            <button type="button">Elsewhere</button>
            <AgendaTooltip tooltip={tooltip} />
        </div>
    );
};

describe("AgendaTooltip", () => {
    it("opens on hover and shows its title and rows", () => {
        render(<Probe />);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

        fireEvent.mouseEnter(screen.getByRole("button", { name: "Entry" }));

        const tooltip = screen.getByRole("tooltip");
        expect(tooltip).toHaveTextContent("Write spec");
        expect(tooltip).toHaveTextContent("Acme");
        expect(tooltip).toHaveTextContent("09:00–10:00");
    });

    it("closes on mouse leave", () => {
        render(<Probe />);
        const entry = screen.getByRole("button", { name: "Entry" });

        fireEvent.mouseEnter(entry);
        fireEvent.mouseLeave(entry);

        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });

    it("opens on keyboard focus and closes on blur", () => {
        render(<Probe />);
        const entry = screen.getByRole("button", { name: "Entry" });

        fireEvent.focus(entry);
        expect(screen.getByRole("tooltip")).toHaveTextContent("Write spec");

        fireEvent.blur(entry);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });

    it("closes on scroll and resize", () => {
        render(<Probe />);
        const entry = screen.getByRole("button", { name: "Entry" });

        fireEvent.mouseEnter(entry);
        fireEvent.scroll(window);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

        fireEvent.mouseEnter(entry);
        fireEvent.resize(window);
        expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });
});
