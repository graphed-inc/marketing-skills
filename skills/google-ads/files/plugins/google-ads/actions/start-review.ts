import { action } from "@graphed/cloud-sdk";
import { concurrency, reviewInput } from "../inputs.js";
import { runReview } from "../workflows/review.js";
export default action(
  { input: reviewInput, confirm: true, concurrency },
  runReview,
);
