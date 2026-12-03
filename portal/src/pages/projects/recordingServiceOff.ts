// W-13 (WP-20): the recordings read's answer when no recording service is set up. Pages hide their
// recordings block for it instead of showing a configuration message to the person.
export const RECORDING_SERVICE_OFF = 'The call recording service is not configured.';
export const isRecordingServiceOff = (error: string | null | undefined): boolean => error === RECORDING_SERVICE_OFF;
