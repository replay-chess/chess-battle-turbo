plugins {
    id("rc.android.library")
    id("rc.android.compose")
}

dependencies {
    // Squares, sides and moves are in the signatures of the board.
    api(project(":core:chess"))
    implementation(project(":core:designsystem"))
    // Back closes the promotion picker.
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
}
