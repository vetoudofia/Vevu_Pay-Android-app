import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

export interface ParsedEdgeError {
  message: string;
  code?: string;
  status?: number;
  rawError?: string;
  currentAmountChargedNgn?: number;
}

export async function parseGsubzError(
  error: unknown,
  fallback = "Request failed. Please try again."
): Promise<ParsedEdgeError> {
  if (error instanceof FunctionsHttpError) {
    const res = error.context as Response | undefined;
    const status = res?.status;

    if (res) {
      try {
        const body = await res.clone().json();
        const message =
          (typeof body?.message === "string" && body.message.trim()) ||
          (typeof body?.error === "string" && body.error.trim()) ||
          fallback;

        return {
          message,
          code: typeof body?.code === "string" ? body.code : undefined,
          status,
          rawError: typeof body?.raw_error === "string" ? body.raw_error : undefined,
          currentAmountChargedNgn:
            typeof body?.current_amount_charged_ngn === "number"
              ? body.current_amount_charged_ngn
              : undefined,
        };
      } catch {
        try {
          const text = (await res.clone().text()).trim();
          if (text) return { message: text, status };
        } catch {
          // ignore secondary read failure
        }
      }
    }

    return {
      message: status ? `${fallback} (HTTP ${status})` : error.message || fallback,
      status,
    };
  }

  if (error instanceof FunctionsRelayError || error instanceof FunctionsFetchError) {
    return {
      message: "Network issue reaching the server. Check your connection and try again.",
      code: "NETWORK_ERROR",
    };
  }

  if (error instanceof Error) {
    return { message: error.message || fallback };
  }

  return { message: fallback };
}
