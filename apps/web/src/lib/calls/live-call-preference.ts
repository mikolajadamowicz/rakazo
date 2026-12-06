import { liveCallPreference } from "@rakazo/core";
import { createStoredPreference } from "../preferences/stored-preference";

export const liveCalls = createStoredPreference(liveCallPreference);
