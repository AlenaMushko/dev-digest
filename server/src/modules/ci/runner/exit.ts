import type { CiExecutionStatus, CiFailOn, CiVerdict } from '@devdigest/shared';
import { EXIT_ERROR, EXIT_FAIL, EXIT_FORK, EXIT_PASS } from './constants.js';

/**
 * R8 matrix. Depends only on execution status, verdict and `ci_fail_on`; publishing never
 * enters. Exit 1 is reachable only for completed + fail in blocking mode.
 */
export function exitCodeFor(input: {
  status: CiExecutionStatus;
  verdict: CiVerdict | null;
  failOn: CiFailOn;
}): number {
  if (input.failOn === 'never') return EXIT_PASS;
  if (input.status === 'completed') return input.verdict === 'fail' ? EXIT_FAIL : EXIT_PASS;
  return input.status === 'skipped' ? EXIT_FORK : EXIT_ERROR;
}
