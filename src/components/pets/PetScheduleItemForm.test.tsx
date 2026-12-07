import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { NewPetScheduleItemInput } from "../../lib/pets";
import { PetScheduleItemForm } from "./PetScheduleItemForm";

function openForm(onAddItem: (input: NewPetScheduleItemInput) => string | null) {
    render(<PetScheduleItemForm submitLabel="Add schedule item" onAddItem={onAddItem} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add schedule item" }));
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Evening meal" } });
}

describe("PetScheduleItemForm duration", () => {
    it("passes a whole-minute duration and marks the input as a 1–240 whole-minute field", () => {
        const onAddItem = vi.fn((_input: NewPetScheduleItemInput) => null);
        openForm(onAddItem);

        const input = screen.getByLabelText("Duration (min)");
        expect(input).toHaveAttribute("type", "number");
        expect(input).toHaveAttribute("min", "1");
        expect(input).toHaveAttribute("max", "240");
        expect(input).toHaveAttribute("step", "1");

        fireEvent.change(input, { target: { value: "10" } });
        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        expect(onAddItem).toHaveBeenCalledTimes(1);
        expect(onAddItem.mock.calls[0][0]).toMatchObject({ label: "Evening meal", durationMinutes: 10 });
    });

    it("omits the duration when the field is left blank", () => {
        const onAddItem = vi.fn((_input: NewPetScheduleItemInput) => null);
        openForm(onAddItem);

        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        expect(onAddItem).toHaveBeenCalledTimes(1);
        expect(onAddItem.mock.calls[0][0]).not.toHaveProperty("durationMinutes");
    });

    it("shows the duration field and passes it in interval mode too", () => {
        const onAddItem = vi.fn((_input: NewPetScheduleItemInput) => null);
        openForm(onAddItem);

        fireEvent.change(screen.getByLabelText("Recurrence"), { target: { value: "interval" } });
        fireEvent.change(screen.getByLabelText("Duration (min)"), { target: { value: "240" } });
        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        expect(onAddItem).toHaveBeenCalledTimes(1);
        expect(onAddItem.mock.calls[0][0]).toMatchObject({
            recurrence: { mode: "interval" },
            durationMinutes: 240,
        });
    });

    it.each(["0", "241", "1.5", "-5"])("blocks submit for %s with the inline error", (value) => {
        const onAddItem = vi.fn((_input: NewPetScheduleItemInput) => null);
        openForm(onAddItem);

        fireEvent.change(screen.getByLabelText("Duration (min)"), { target: { value } });
        fireEvent.click(screen.getByRole("button", { name: "Add schedule item" }));

        expect(onAddItem).not.toHaveBeenCalled();
        expect(screen.getByRole("alert")).toHaveTextContent("Duration must be a whole number from 1 to 240 minutes.");
    });
});
