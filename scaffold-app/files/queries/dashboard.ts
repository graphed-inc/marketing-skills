import { query } from "@graphed/cloud-sdk";
import { periodSchema, dashboardData } from "../shared/dashboard";
export default query({ input: periodSchema }, async (input) =>
  dashboardData(input),
);
