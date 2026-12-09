import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { usePM } from "../../state/ProjectManagerContext";

/** Router state that asks Project Manager to open the selected Task's details. */
export interface OpenTaskInProjectsLocationState {
    openTaskDetailsId: string;
}

/** Builds the router state for {@link useOpenTaskInProjects}. */
export function openTaskInProjectsState(taskId: string): OpenTaskInProjectsLocationState {
    return { openTaskDetailsId: taskId };
}

/**
 * Opens a Task in Project Manager: selects it and navigates to the Projects
 * page with an open-details intent, so its details panel shows even when
 * Project Manager mounts after the selection.
 */
export function useOpenTaskInProjects(): (taskId: string) => void {
    const { setSelectedTask } = usePM();
    const navigate = useNavigate();

    return useCallback(
        (taskId: string) => {
            setSelectedTask(taskId);
            navigate("/projects", { state: openTaskInProjectsState(taskId) });
        },
        [navigate, setSelectedTask],
    );
}
