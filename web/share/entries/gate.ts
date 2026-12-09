import '../styles/pages/card.css'
import { keepFragmentOnSubmit } from '../gate/fragment.ts'

// Entry for the gate page: the card stylesheet and the one behaviour a gate
// needs, keeping the link's fragment through Open. It imports nothing else,
// so a gate never loads viewer, panel or media code. The build inlines the
// module below; Go runs the output as a classic script after the form.
keepFragmentOnSubmit(document, window.location)
