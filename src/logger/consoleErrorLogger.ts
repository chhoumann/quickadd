import { ErrorLevel } from "./errorLevel";
import { QuickAddLogger } from "./quickAddLogger";

/**
 * Passes native Error objects to the console, which keeps the history and
 * renders their stack traces. Plain messages show at DevTools' Verbose level.
 */
export class ConsoleErrorLogger extends QuickAddLogger {
	public logError(errorMsg: string, stack?: string, originalError?: Error) {
		const error = this.getQuickAddError(errorMsg, ErrorLevel.Error, stack, originalError);

		const errorToLog = originalError || new Error(errorMsg);
		
		console.error(this.formatOutputString(error), errorToLog);
	}

	public logWarning(warningMsg: string, stack?: string, originalError?: Error) {
		const warning = this.getQuickAddError(warningMsg, ErrorLevel.Warning, stack, originalError);

		const errorToLog = originalError || new Error(warningMsg);
		
		console.warn(this.formatOutputString(warning), errorToLog);
	}

	public logMessage(logMsg: string, stack?: string, originalError?: Error) {
		const log = this.getQuickAddError(logMsg, ErrorLevel.Log, stack, originalError);
		console.debug(this.formatOutputString(log));
	}
}
