import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { usePM } from "../../state/ProjectManagerContext";

/**
 * Opens a Task in Project Manager: selects it so its details panel shows, then
 * navigates to the Projects page.
 */
export function useOpenTaskInProjects(): (taskId: string) => void {
    const { setSelectedTask } = usePM();
    const navigate = useNavigate();

    return useCallback(
        (taskId: string) => {
            setSelectedTask(taskId);
            navigate("/projects");
        },
        [navigate, setSelectedTask],
    );
}
