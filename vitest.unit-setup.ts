// Module server code reads the reader's language from the core's host (eigen-sdk/official reader-locale);
// specs bind a test host: everyone reads English unless a spec binds otherwise (and restores this).
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'

bindTestReaderLocale('en')
