import { DynamicInfo } from "utils/interfaces/others";

export interface DebugInfo {
    logs?: DynamicInfo,
    metrics?: DynamicInfo & { connectionId: string },
    status?: DynamicInfo & { connectionId: string }
}

export type DebugInfoKey = keyof DebugInfo;
