package sh.paseo.keyboard

import android.view.InputDevice
import android.view.MotionEvent
import android.view.ViewGroup
import com.facebook.react.R
import com.facebook.react.uimanager.TouchTargetHelper
import com.swmansion.gesturehandler.react.RNGestureHandlerRootView
import java.lang.ref.WeakReference

object PaseoModelMouseInput {
  private var forwardedDownTime: Long? = null
  private var forwardedRoot: WeakReference<ViewGroup>? = null
  private val targetCoordinates = FloatArray(2)

  fun install() {
    RNGestureHandlerRootView.touchEventAdapter = ::asTouch
  }

  private fun asTouch(root: ViewGroup, event: MotionEvent): MotionEvent? {
    if (!event.isFromSource(InputDevice.SOURCE_MOUSE) || event.pointerCount != 1) return null

    val action = when (event.actionMasked) {
      MotionEvent.ACTION_BUTTON_PRESS -> {
        if (event.actionButton != MotionEvent.BUTTON_PRIMARY || forwardedDownTime == event.downTime) return null
        MotionEvent.ACTION_DOWN
      }
      MotionEvent.ACTION_BUTTON_RELEASE -> MotionEvent.ACTION_UP
      else -> event.actionMasked
    }
    when (action) {
      MotionEvent.ACTION_DOWN -> {
        forwardedDownTime = null
        if (event.buttonState != 0 && event.buttonState != MotionEvent.BUTTON_PRIMARY) return null
        val target = TouchTargetHelper.findTargetPathAndCoordinatesForTouch(
          event.x, event.y, root, targetCoordinates,
        )
        if (target.none { it.getView()?.getTag(R.id.view_tag_native_id) == "paseo-model-browser-row" }) {
          return null
        }
        forwardedDownTime = event.downTime
        forwardedRoot = WeakReference(root)
      }
      MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (forwardedDownTime != event.downTime || forwardedRoot?.get() !== root) return null
        if (event.actionMasked == MotionEvent.ACTION_BUTTON_RELEASE &&
          event.actionButton != MotionEvent.BUTTON_PRIMARY
        ) return null
      }
      else -> return null
    }

    if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
      forwardedDownTime = null
      forwardedRoot = null
    }

    val properties = MotionEvent.PointerProperties().also {
      event.getPointerProperties(0, it)
      it.toolType = MotionEvent.TOOL_TYPE_FINGER
    }
    val coordinates = MotionEvent.PointerCoords().also { event.getPointerCoords(0, it) }
    return MotionEvent.obtain(
      event.downTime, event.eventTime, action, 1, arrayOf(properties), arrayOf(coordinates),
      event.metaState, 0, event.xPrecision, event.yPrecision, event.deviceId, event.edgeFlags,
      InputDevice.SOURCE_TOUCHSCREEN, event.flags,
    )
  }
}
