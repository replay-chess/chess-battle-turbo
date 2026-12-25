package tech.playchess.replaychess.core.designsystem.component

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicSecureTextField
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.maxLengthTrim
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.roundToInt

/** Label above, hint or error below any input. The input itself also needs the label for TalkBack. */
@Composable
fun RcField(label: String, modifier: Modifier = Modifier, hint: String? = null, error: String? = null, content: @Composable () -> Unit) {
    val colors = RcTheme.colors
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(RcSpacing.fieldGap)) {
        RcText(label, RcTextRole.UiStrong, color = colors.text)
        content()
        when {
            error != null -> Row(
                Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
            ) {
                RcLeadingIcon(RcIcon.FieldError, RcTextRole.Ui, colors.bad, size = 14.dp)
                RcText(error, RcTextRole.Ui, color = colors.bad)
            }
            hint != null -> RcText(hint, RcTextRole.Caption, color = colors.textSoft)
        }
    }
}

/** What the keyboard and autofill should know about a field. */
enum class RcInputKind(internal val keyboard: KeyboardOptions, internal val content: () -> ContentType? = { null }) {
    Text(KeyboardOptions(capitalization = KeyboardCapitalization.Sentences)),

    /** Names on Chess.com, codes of friends: no capitals and no corrections. */
    Username(
        KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false),
        { ContentType.Username },
    ),
    Email(
        KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Email),
        { ContentType.EmailAddress },
    ),
    Number(KeyboardOptions(keyboardType = KeyboardType.Number)),
}

/**
 * One line of text. Put it into [RcField] to give it a visible label. Keep the [state] in the view model and read `state.text`.
 */
@Composable
fun RcTextField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    kind: RcInputKind = RcInputKind.Text,
    imeAction: ImeAction = ImeAction.Done,
    error: String? = null,
    enabled: Boolean = true,
    readOnly: Boolean = false,
    leading: RcIcon? = null,
    trailing: (@Composable () -> Unit)? = null,
    inputTransformation: InputTransformation? = null,
    onSubmit: (() -> Unit)? = null,
) {
    val source = remember { MutableInteractionSource() }
    val content = remember(kind) { kind.content() }
    BasicTextField(
        state = state,
        modifier = modifier.fillMaxWidth().semantics {
            contentDescription = label
            if (error != null) error(error)
            if (content != null) contentType = content
        },
        enabled = enabled,
        readOnly = readOnly,
        inputTransformation = inputTransformation,
        textStyle = inputStyle(enabled),
        keyboardOptions = kind.keyboard.copy(imeAction = imeAction),
        onKeyboardAction = { default -> if (onSubmit != null) onSubmit() else default() },
        lineLimits = TextFieldLineLimits.SingleLine,
        interactionSource = source,
        cursorBrush = SolidColor(RcTheme.colors.accent),
        decorator = { field ->
            FieldBox(source, error != null, enabled, leading, trailing) {
                if (placeholder != null && state.text.isEmpty()) Placeholder(placeholder)
                field()
            }
        },
    )
}

/**
 * Several lines of text: a note, a message, a bio. It grows with the text from [minLines] to [maxLines] and scrolls from there.
 *
 * @param limit the longest text. What is typed after it is dropped, and the count is shown below the text
 */
@Composable
fun RcTextArea(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String? = null,
    limit: Int? = null,
    minLines: Int = 3,
    maxLines: Int = 8,
    error: String? = null,
    enabled: Boolean = true,
) {
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    BasicTextField(
        state = state,
        modifier = modifier.fillMaxWidth().semantics {
            contentDescription = label
            if (error != null) error(error)
        },
        enabled = enabled,
        inputTransformation = remember(limit) { limit?.let(InputTransformation::maxLengthTrim) },
        textStyle = inputStyle(enabled),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        lineLimits = TextFieldLineLimits.MultiLine(minLines, maxLines),
        interactionSource = source,
        cursorBrush = SolidColor(RcTheme.colors.accent),
        decorator = { field ->
            Column(
                Modifier
                    .background(if (enabled) RcTheme.colors.surface else RcTheme.colors.fill)
                    .fieldBorder(error != null, focused)
                    .padding(horizontal = RcSpacing.inputPadding, vertical = RcSpacing.s12),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
            ) {
                Box {
                    if (placeholder != null && state.text.isEmpty()) Placeholder(placeholder)
                    field()
                }
                if (limit != null) {
                    RcText(
                        "${state.text.length} / $limit",
                        RcTextRole.Axis,
                        Modifier.align(Alignment.End).clearAndSetSemantics { },
                        color = RcTheme.colors.textSoft,
                    )
                }
            }
        },
    )
}

/** Dots for the letters, with a button that shows them. */
@Composable
fun RcPasswordField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    newPassword: Boolean = false,
    imeAction: ImeAction = ImeAction.Done,
    error: String? = null,
    enabled: Boolean = true,
    onSubmit: (() -> Unit)? = null,
) {
    val source = remember { MutableInteractionSource() }
    var shown by rememberSaveable { mutableStateOf(false) }
    BasicSecureTextField(
        state = state,
        modifier = modifier.fillMaxWidth().semantics {
            contentDescription = label
            contentType = if (newPassword) ContentType.NewPassword else ContentType.Password
            if (error != null) error(error)
        },
        enabled = enabled,
        textStyle = inputStyle(enabled),
        keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.None,
            autoCorrectEnabled = false,
            keyboardType = KeyboardType.Password,
            imeAction = imeAction,
        ),
        onKeyboardAction = { default -> if (onSubmit != null) onSubmit() else default() },
        interactionSource = source,
        cursorBrush = SolidColor(RcTheme.colors.accent),
        textObfuscationMode = if (shown) TextObfuscationMode.Visible else TextObfuscationMode.RevealLastTyped,
        decorator = { field ->
            FieldBox(
                source,
                invalid = error != null,
                enabled = enabled,
                leading = null,
                trailing = {
                    RcIconButton(
                        if (shown) RcIcon.HidePassword else RcIcon.ShowPassword,
                        if (shown) "Hide Password" else "Show Password",
                        iconSize = RcSize.iconControl,
                        enabled = enabled,
                    ) { shown = !shown }
                },
            ) { field() }
        },
    )
}

/** Looks through a list while the person types. */
@Composable
fun RcSearchField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String = label,
    onSearch: () -> Unit = {},
) {
    RcTextField(
        state = state,
        label = label,
        modifier = modifier,
        placeholder = placeholder,
        imeAction = ImeAction.Search,
        leading = RcIcon.Search,
        trailing = if (state.text.isEmpty()) {
            null
        } else {
            { RcIconButton(RcIcon.Close, "Clear Search", iconSize = RcSize.iconControl) { state.clearText() } }
        },
        onSubmit = onSearch,
    )
}

/** Six boxes for the code from the sign-in mail. One real field lies under them, so that paste and autofill work. */
@Composable
fun RcCodeField(
    state: TextFieldState,
    label: String,
    modifier: Modifier = Modifier,
    length: Int = 6,
    error: String? = null,
    enabled: Boolean = true,
    onComplete: (String) -> Unit = {},
) {
    val colors = RcTheme.colors
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val digits = remember(length, onComplete) {
        InputTransformation {
            val typed = asCharSequence().filter(Char::isDigit)
            // A digit after a full code starts the next one: nobody deletes six wrong digits.
            val clean = (if (originalText.length == length && typed.length > length) typed.drop(length) else typed).take(length).toString()
            if (clean != toString()) replace(0, this.length, clean)
            if (clean.length == length && originalText.toString() != clean) onComplete(clean)
        }
    }
    BasicTextField(
        state = state,
        modifier = modifier.fillMaxWidth().semantics {
            contentDescription = label
            contentType = ContentType.SmsOtpCode
            if (error != null) error(error)
        },
        enabled = enabled,
        inputTransformation = digits,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
        lineLimits = TextFieldLineLimits.SingleLine,
        interactionSource = source,
        cursorBrush = SolidColor(Color.Transparent),
        decorator = {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                val text = state.text.toString()
                repeat(length) { index ->
                    val current = focused && index == text.length.coerceAtMost(length - 1)
                    Box(
                        Modifier
                            .weight(1f)
                            .heightIn(min = RcSize.codeBox)
                            .background(if (enabled) colors.surface else colors.fill)
                            .fieldBorder(error != null, current),
                        contentAlignment = Alignment.Center,
                    ) {
                        RcText(
                            text.getOrNull(index)?.toString().orEmpty(),
                            RcTextRole.CodeInput,
                            color = if (enabled) colors.text else colors.textDisabled,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }
        },
    )
}

/**
 * The question to the coach. It grows from 48 to 108 and scrolls from there.
 *
 * @param answering the coach is writing: the button stops it
 */
@Composable
fun RcComposer(
    state: TextFieldState,
    label: String,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = label,
    enabled: Boolean = true,
    answering: Boolean = false,
    onStop: () -> Unit = {},
) {
    val source = remember { MutableInteractionSource() }
    val canSend = enabled && state.text.isNotBlank()
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.Bottom) {
        BasicTextField(
            state = state,
            modifier = Modifier.weight(1f).semantics { contentDescription = label },
            enabled = enabled,
            textStyle = inputStyle(enabled),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
            onKeyboardAction = { if (canSend && !answering) onSend() },
            interactionSource = source,
            cursorBrush = SolidColor(RcTheme.colors.accent),
            decorator = { field ->
                val focused by source.collectIsFocusedAsState()
                Box(
                    Modifier
                        .heightIn(min = RcSize.input, max = RcSize.composerMax)
                        .background(if (enabled) RcTheme.colors.surface else RcTheme.colors.fill)
                        .fieldBorder(false, focused)
                        .padding(horizontal = RcSpacing.inputPadding, vertical = RcSpacing.s12),
                ) {
                    if (state.text.isEmpty()) Placeholder(placeholder)
                    field()
                }
            },
        )
        if (answering) {
            RcIconButton(RcIcon.Stop, "Stop the Answer", variant = RcIconButtonVariant.Outline, onClick = onStop)
        } else {
            SendButton(canSend, onSend)
        }
    }
}

@Composable
private fun SendButton(enabled: Boolean, onSend: () -> Unit) {
    val colors = RcTheme.colors
    Box(
        Modifier
            .size(RcSize.iconButtonLarge)
            .background(if (enabled) colors.accent else colors.accentDisabled)
            .rcControl(remember { MutableInteractionSource() }, onSend, enabled)
            .semantics { contentDescription = "Send" },
        contentAlignment = Alignment.Center,
    ) {
        // The set has no upward arrow: the forward one, turned.
        RcIconImage(RcIcon.Forward, Modifier.rcQuarterLeft(), size = RcSize.iconControlBar, tint = colors.onAccent)
    }
}

/** The chosen one of several values. It opens a menu with all of them. */
@Composable
fun <T> RcSelect(
    options: List<RcOption<T>>,
    selected: T?,
    onSelect: (T) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    placeholder: String = "Choose",
    error: String? = null,
    enabled: Boolean = true,
) {
    val colors = RcTheme.colors
    var open by remember { mutableStateOf(false) }
    val source = remember { MutableInteractionSource() }
    val current = options.firstOrNull { it.value == selected }
    Box(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = RcSize.input)
                .background(if (enabled) colors.surface else colors.fill)
                .fieldBorder(error != null, open)
                .rcControl(source, { open = true }, enabled, Role.DropdownList)
                .semantics(mergeDescendants = true) {
                    contentDescription = label
                    stateDescription = current?.label ?: placeholder
                    if (error != null) error(error)
                }
                .padding(horizontal = RcSpacing.inputPadding, vertical = RcSpacing.s4),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcText(
                current?.label ?: placeholder,
                RcTextRole.Input,
                Modifier.weight(1f),
                color = when {
                    !enabled -> colors.textDisabled
                    current == null -> colors.textSecondary
                    else -> colors.text
                },
                maxLines = 1,
            )
            RcIconImage(RcIcon.Disclosure, tint = if (enabled) colors.textSoft else colors.textDisabled)
        }
        RcMenu(
            expanded = open,
            onDismiss = { open = false },
            items = options.map { option ->
                RcMenuItem(option.label, option.icon, checked = option.value == selected, enabled = option.enabled) { onSelect(option.value) }
            },
        )
    }
}

@Composable
private fun inputStyle(enabled: Boolean) =
    RcTheme.type.input.merge(color = if (enabled) RcTheme.colors.text else RcTheme.colors.textDisabled)

@Composable
private fun Placeholder(text: String) = RcText(text, RcTextRole.Input, color = RcTheme.colors.textSecondary, maxLines = 1)

@Composable
private fun FieldBox(
    source: MutableInteractionSource,
    invalid: Boolean,
    enabled: Boolean,
    leading: RcIcon?,
    trailing: (@Composable () -> Unit)?,
    field: @Composable () -> Unit,
) {
    val colors = RcTheme.colors
    val focused by source.collectIsFocusedAsState()
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = RcSize.input)
            .background(if (enabled) colors.surface else colors.fill)
            .fieldBorder(invalid, focused)
            .padding(start = RcSpacing.inputPadding, end = if (trailing == null) RcSpacing.inputPadding else 0.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            RcIconImage(leading, tint = colors.textSoft)
            Spacer(Modifier.width(RcSpacing.s8))
        }
        Box(Modifier.weight(1f).padding(vertical = RcSpacing.s8)) { field() }
        trailing?.invoke()
    }
}

/** 1 around it; 2 while it has the focus or is wrong, inside the same box. */
@Composable
private fun Modifier.fieldBorder(invalid: Boolean, focused: Boolean): Modifier {
    val colors = RcTheme.colors
    return when {
        invalid -> border(RcStroke.hairline + RcStroke.selectedInset, colors.bad)
        focused -> border(RcStroke.focus, colors.text)
        else -> border(RcStroke.hairline, colors.borderInput)
    }
}

/** Minus, the value, plus. [valueText] is what is shown and read: "10 min". */
@Composable
fun RcStepper(
    value: Int,
    onChange: (Int) -> Unit,
    range: IntRange,
    label: String,
    modifier: Modifier = Modifier,
    step: Int = 1,
    enabled: Boolean = true,
    valueText: (Int) -> String = Int::toString,
) {
    val colors = RcTheme.colors
    val span = range.first.toFloat()..range.last.toFloat()
    Row(
        modifier
            .height(RcSize.input)
            .background(colors.surface)
            .border(RcStroke.hairline, colors.borderStrong)
            .rcAdjustable(value.toFloat(), span, label, valueText(value), step.toFloat(), enabled) {
                onChange(snap(it, span, step.toFloat()).roundToInt())
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StepButton(plus = false, "Less", enabled && value > range.first) { onChange((value - step).coerceIn(range)) }
        RcVerticalDivider(color = colors.borderStrong)
        Box(Modifier.weight(1f, fill = false).widthIn(min = 72.dp).padding(horizontal = RcSpacing.s8), contentAlignment = Alignment.Center) {
            RcText(valueText(value), RcTextRole.Move, color = if (enabled) colors.text else colors.textDisabled, maxLines = 1)
        }
        RcVerticalDivider(color = colors.borderStrong)
        StepButton(plus = true, "More", enabled && value < range.last) { onChange((value + step).coerceIn(range)) }
    }
}
