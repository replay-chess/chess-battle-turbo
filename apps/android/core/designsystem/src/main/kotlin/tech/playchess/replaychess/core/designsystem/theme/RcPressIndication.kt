package tech.playchess.replaychess.core.designsystem.theme

import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.interaction.FocusInteraction
import androidx.compose.foundation.interaction.HoverInteraction
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.DrawModifierNode
import kotlinx.coroutines.launch

/** A pressed control gets a flat tint over its own bounds: no ripple and no circle (`05` section 8). */
internal data class RcPressIndication(private val color: Color) : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = PressNode(interactionSource, color)
}

private class PressNode(private val source: InteractionSource, private val color: Color) : Modifier.Node(), DrawModifierNode {
    private var presses by mutableIntStateOf(0)
    private var pointers by mutableIntStateOf(0)

    override fun onAttach() {
        presses = 0
        pointers = 0
        coroutineScope.launch {
            source.interactions.collect { interaction ->
                when (interaction) {
                    is PressInteraction.Press -> presses++
                    is PressInteraction.Release, is PressInteraction.Cancel -> presses = (presses - 1).coerceAtLeast(0)
                    is HoverInteraction.Enter, is FocusInteraction.Focus -> pointers++
                    is HoverInteraction.Exit, is FocusInteraction.Unfocus -> pointers = (pointers - 1).coerceAtLeast(0)
                }
            }
        }
    }

    override fun ContentDrawScope.draw() {
        drawContent()
        when {
            presses > 0 -> drawRect(color)
            pointers > 0 -> drawRect(color, alpha = 0.5f)
        }
    }
}
