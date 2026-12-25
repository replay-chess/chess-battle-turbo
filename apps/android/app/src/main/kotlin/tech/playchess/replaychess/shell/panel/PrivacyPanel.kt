package tech.playchess.replaychess.shell.panel

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.ConsentMethod
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LegalDocument
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonPair
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcSwitchRow
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.shell.Panel

/** What the app may record (`11` section 13). There is no other kind of recording to ask for (ruling R32). */
@Composable
internal fun PrivacyPanel() = Panel(gap = RcSpacing.s12, side = 0.dp) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    var analytics by rememberSaveable { mutableStateOf(false) }
    // The choice of now, once it is read.
    val device by LocalAppServices.current.prefs.device.collectAsStateWithLifecycle()
    var isRead by rememberSaveable { mutableStateOf(false) }
    if (!isRead) {
        analytics = device.analyticsAllowed
        isRead = true
    }
    val answer = rememberConsentAnswer(onDone = navigator::pop)
    val margin = Modifier.padding(horizontal = RcSpacing.sheetPadding)
    RcText(
        "Everything except essential is off until you switch it on. You can change this any time in Settings.",
        RcTextRole.Body,
        margin,
        color = colors.textSoft,
    )
    Column {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = RcSize.rowSwitch)
                .rcEdges(colors.borderSubtle, bottom = true)
                .semantics(mergeDescendants = true) {}
                .padding(horizontal = RcSpacing.sheetPadding, vertical = RcSpacing.s6),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
                RcText("Essential", RcTextRole.Body, color = colors.text)
                RcText("Sign-in, your board settings, keeping games in sync.", RcTextRole.Ui, color = colors.textSoft)
            }
            RcText("Always on", RcTextRole.Overline, color = colors.textSoft)
        }
        RcSwitchRow(
            "Analytics",
            analytics,
            { analytics = it },
            Modifier.testTag("consent-analytics"),
            note = "PostHog: which screens are used, so we fix the right things.",
            last = true,
        )
    }
    Column(margin, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton("Save Choices", { answer(ConsentMethod.Save, analytics) }, Modifier.fillMaxWidth())
        BothAnswers(answer)
    }
    RcButton(
        "Cookie Policy",
        { navigator.push(AppRoute.Legal(LegalDocument.Cookies)) },
        Modifier.align(Alignment.CenterHorizontally),
        variant = RcButtonVariant.Text,
    )
}

/**
 * The question itself, once, above the tab bar of Home. It takes room from the screen and does not lie over it.
 *
 * @param maxHeight the most it may take of the window
 * @param atEdge nothing stands below it, so it keeps clear of the navigation bar itself
 */
@Composable
internal fun ConsentCard(maxHeight: Dp, atEdge: Boolean) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    val answer = rememberConsentAnswer()
    Box(
        Modifier
            .fillMaxWidth()
            .heightIn(max = maxHeight)
            .background(colors.surface)
            .rcEdges(colors.borderStrong, top = true)
            .then(if (atEdge) Modifier.navigationBarsPadding() else Modifier)
            .testTag("consent-card"),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier
                .verticalScroll(rememberScrollState())
                .widthIn(max = RcSize.readableMaxWidth + RcSpacing.screenMargin * 2)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin)
                .padding(top = RcSpacing.cardPaddingCompact, bottom = RcSpacing.s4),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcText("Help us fix the right things?", RcTextRole.Button, Modifier.semantics { heading() }, color = colors.text)
                RcText("Analytics (PostHog) stays off unless you allow it.", RcTextRole.Ui, color = colors.textSoft)
            }
            BothAnswers(answer)
            RcButton(
                "Preferences",
                { navigator.present(AppRoute.PrivacyChoices) },
                Modifier.align(Alignment.CenterHorizontally),
                variant = RcButtonVariant.Text,
            )
        }
    }
}

/** The same weight for both answers. */
@Composable
private fun BothAnswers(answer: (ConsentMethod, Boolean) -> Unit) = RcButtonPair(
    first = { RcButton("Reject Non-Essential", { answer(ConsentMethod.Reject, false) }, it, variant = RcButtonVariant.Secondary) },
    second = { RcButton("Accept All", { answer(ConsentMethod.AcceptAll, true) }, it, variant = RcButtonVariant.Secondary) },
)

@Composable
private fun rememberConsentAnswer(onDone: () -> Unit = {}): (ConsentMethod, Boolean) -> Unit {
    val consent = LocalAppServices.current.consent
    val overlays = LocalRcOverlays.current
    return { method, analytics ->
        consent.choose(analytics, method)
        val text = when (method) {
            ConsentMethod.AcceptAll -> "Analytics allowed"
            ConsentMethod.Reject -> "Only essential"
            else -> "Your choices are saved"
        }
        overlays.toast(RcToast(text, RcToastKind.Success, id = "consent"))
        onDone()
    }
}
