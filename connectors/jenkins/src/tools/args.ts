/** The job argument several Jenkins tool modules share. */

import { z } from "zod";

export const jobNameSchema = z.object({
  jobName: z.string().min(1).describe("Job full name (e.g. folder/sub/job)"),
});
